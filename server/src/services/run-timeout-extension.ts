import { alias } from "drizzle-orm/pg-core";
import { and, eq, ne, notInArray } from "drizzle-orm";
import { agents, heartbeatRuns, issues, type Db } from "@paperclipai/db";
import { resolveAdapterTimeoutExtensionPolicy, type IssueThreadInteraction } from "@paperclipai/shared";
import type { AdapterDeadlineControl, AdapterExecutionTimeoutMetadata, RunDeadlineController, RunDeadlineSnapshot } from "@paperclipai/adapter-utils";
import { readRunDeadlineTimeoutMetadata } from "@paperclipai/adapter-utils/deadline-controller";
import { conflict, forbidden, HttpError, unprocessable } from "../errors.js";
import { logger } from "../middleware/logger.js";
import { redactSensitiveText } from "../redaction.js";
import { issueThreadInteractionService } from "./issue-thread-interactions.js";
import type { createHeartbeatLifecycle } from "./heartbeat/run-lifecycle.js";
import type { WakeupOptions } from "./heartbeat/run-preparation.js";
import type { publishLiveEvent } from "./live-events.js";
import { logActivity } from "./activity-log.js";
import { assertAgentRunWriteAllowed } from "../agent-run-cancellation.js";
import { evaluateAgentInvokabilityFromDb } from "./agent-invokability.js";

export const TIMEOUT_EXTENSION_KEY_PREFIX = "timeout-extension:";
const SYSTEM_ACTOR = "run-timeout-extension";
const QUESTION_ID = "timeout_extension_decision";
const REQUEST_EXPIRED = "The timeout extension request expired after the wrap-up period.";
const OPTION_ACTIONS = {
  extend_primary: "extend",
  extend_double: "extend",
  make_unlimited: "unlimited",
  deny_terminate: "deny",
} as const;
type Decision = (typeof OPTION_ACTIONS)[keyof typeof OPTION_ACTIONS];
type DecisionActor = { actorType: "user" | "agent"; actorId: string; runId?: string | null; agentApiKeyId?: string | null };
type ApplyDecisionInput = {
  runId: string;
  companyId: string;
  decision: Decision;
  extraSec?: number;
  decidedBy?: DecisionActor;
  note?: string;
  interactionId?: string;
};

type IssueRef = { id: string; identifier?: string | null };
type SessionDeps = {
  db: Db;
  run: Pick<typeof heartbeatRuns.$inferSelect, "id" | "companyId" | "startedAt">;
  agent: Pick<typeof agents.$inferSelect, "id" | "name" | "role" | "adapterType">;
  issueRef: IssueRef | null;
  adapterConfig: Record<string, unknown>;
  signal?: AbortSignal;
  getProgressSummary: () => { lastOutputAtMs: number | null; excerpt: string };
  appendRunEvent: (event: Parameters<ReturnType<typeof createHeartbeatLifecycle>["appendRunEvent"]>[1]) => Promise<unknown>;
  onLog: (stream: "stderr", message: string) => Promise<void>;
  enqueueWakeup: (agentId: string, opts: WakeupOptions) => Promise<unknown>;
  publishLiveEvent: typeof publishLiveEvent;
};

type ActiveRunTimeoutHandle = {
  deps: SessionDeps;
  policy: ReturnType<typeof resolveAdapterTimeoutExtensionPolicy>;
  controller: RunDeadlineController;
  pending: IssueThreadInteraction | null;
  requesting: Promise<void> | null;
  grantsBeforeAttach: number;
  observe: (work: Promise<unknown>) => void;
};

const activeRunTimeoutHandles = new Map<string, ActiveRunTimeoutHandle>();
const interactionToRunId = new Map<string, string>();

export function getRunTimeoutExtensionApprovalPrompt(companyId: string, agentId: string, interactionId: string) {
  const runId = interactionToRunId.get(interactionId);
  const handle = runId ? activeRunTimeoutHandles.get(runId) : undefined;
  const card = handle?.pending;
  if (!card || card.companyId !== companyId || card.addresseeAgentId !== agentId ||
      handle?.controller.snapshot().expired || handle?.deps.signal?.aborted) return null;
  return `### Pending timeout extension decision\n\nReview interaction ${card.id} on child task ${card.issueId} and submit a decision promptly. The child run is still live.\n\n`;
}

function liveSnapshot(handle: ActiveRunTimeoutHandle): RunDeadlineSnapshot {
  const snapshot = handle.controller.snapshot();
  if (snapshot.disposed || snapshot.expired || handle.deps.signal?.aborted ||
      activeRunTimeoutHandles.get(handle.deps.run.id) !== handle) {
    throw conflict("The run no longer has a live timeout");
  }
  return snapshot;
}

async function findSupervisor(db: Db, companyId: string, issueId: string, agentId: string) {
  const parent = alias(issues, "timeout_extension_parent");
  const [supervisor] = await db.select({
    id: agents.id, companyId: agents.companyId, name: agents.name, reportsTo: agents.reportsTo,
    status: agents.status, parentIssueId: parent.id,
  }).from(issues)
    .innerJoin(parent, and(eq(parent.id, issues.parentId), eq(parent.companyId, companyId)))
    .innerJoin(agents, and(eq(agents.id, parent.assigneeAgentId), eq(agents.companyId, companyId)))
    .where(and(eq(issues.id, issueId), eq(issues.companyId, companyId), ne(agents.id, agentId),
      eq(agents.lifecycleState, "ready"), notInArray(agents.status, ["paused", "terminated", "pending_approval"])));
  return supervisor && (await evaluateAgentInvokabilityFromDb(db, supervisor)).invokable ? supervisor : null;
}

async function withdrawPending(handle: ActiveRunTimeoutHandle, reason: string) {
  const { pending, deps } = handle;
  if (!pending) return;
  handle.pending = null;
  interactionToRunId.delete(pending.id);
  try {
    await issueThreadInteractionService(deps.db).withdrawInteraction(
      { id: pending.issueId, companyId: pending.companyId }, pending.id, { reason }, { systemId: SYSTEM_ACTOR },
    );
    deps.publishLiveEvent({
      companyId: pending.companyId,
      type: "heartbeat.run.timeout_extension_closed",
      payload: { runId: deps.run.id, agentId: deps.agent.id, issueId: pending.issueId, interactionId: pending.id },
    });
  } catch (error) {
    // An issue closure or a concurrently committed answer already retired the card.
    if (!(error instanceof HttpError && (error.status === 404 || error.status === 409))) throw error;
  }
}

function hasQuota(handle: ActiveRunTimeoutHandle, snapshot: RunDeadlineSnapshot) {
  return handle.policy.maxExtensions === 0 ||
    handle.grantsBeforeAttach + snapshot.extensionsGranted < handle.policy.maxExtensions;
}

/** Adapter stdout can be NDJSON, including a tail beginning or ending mid-event. */
export function readableTimeoutProgress(output: string): string {
  function readable(value: unknown): string {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.map(readable).filter(Boolean).join(" ");
    if (!value || typeof value !== "object") return "";
    const event = value as Record<string, unknown>;
    if (typeof event.command === "string") return `Running command: ${event.command}`;
    for (const key of ["text", "message", "content", "item", "delta", "output"]) {
      const text = readable(event[key]);
      if (text) return text;
    }
    return "";
  }
  return output.split(/\r?\n/).flatMap(line => {
    const trimmed = line.trim();
    if (!trimmed) return [];
    try {
      return [readable(JSON.parse(trimmed))];
    } catch {
      // Parse known string fields even when a bounded stdout tail cuts the event.
      if (/^[{[\]}]|"[\w.-]+"\s*:/.test(trimmed)) {
        const field = /"(command|text|message)"\s*:\s*"((?:[^"\\]|\\.)*)("|$)/.exec(trimmed);
        if (!field) return [];
        let text: string;
        try { text = JSON.parse(`"${field[2]}"`) as string; }
        catch { return []; }
        return [field[1] === "command" ? `Running command: ${text}` : text];
      }
      return [trimmed];
    }
  }).filter(Boolean).join("\n");
}

export function createRunTimeoutExtensionSession(deps: SessionDeps) {
  const { db, run, agent, issueRef } = deps;
  const policy = resolveAdapterTimeoutExtensionPolicy(deps.adapterConfig);
  const effects = new Set<Promise<unknown>>();
  let cycle = 0;
  let previousGrants = 0;
  let timeoutMetadata: AdapterExecutionTimeoutMetadata | undefined;
  let closed = false;

  function reportError(error: unknown) {
    logger.warn({ err: error, runId: run.id }, "Run timeout extension operation failed");
  }

  function observe(work: Promise<unknown>) {
    const observed = work.catch(reportError).finally(() => effects.delete(observed));
    effects.add(observed);
  }

  async function requestExtension(handle: ActiveRunTimeoutHandle, snapshot: RunDeadlineSnapshot, issueRef: IssueRef, progressExcerpt: string) {
    const supervisor = await findSupervisor(db, run.companyId, issueRef.id, agent.id);
    if (activeRunTimeoutHandles.get(run.id) !== handle || deps.signal?.aborted || handle.controller.snapshot().expired) return;
    const remaining = Math.max(0, Math.ceil(((snapshot.deadlineAtMs ?? Date.now()) - Date.now()) / 1000));
    const elapsed = Math.max(0, Math.floor((Date.now() - (run.startedAt?.getTime() ?? snapshot.startedAtMs)) / 1000));
    const label = (issueRef.identifier ?? issueRef.id).slice(0, 80);
    const agentName = agent.name.slice(0, 120);
    const used = handle.grantsBeforeAttach + snapshot.extensionsGranted;
    cycle = Math.max(cycle + 1, used + 1);
    const excerpt = redactSensitiveText(readableTimeoutProgress(progressExcerpt)).slice(-1200)
      .replace(/[\u0000-\u001F\u007F]/g, " ").trim()
      .replace(/[\\`*_[\]<>]/g, "\\$&");
    const interaction = await issueThreadInteractionService(db).create(
      { id: issueRef.id, companyId: run.companyId },
      {
        kind: "ask_user_questions",
        idempotencyKey: `${TIMEOUT_EXTENSION_KEY_PREFIX}${run.id}:${cycle}`,
        sourceRunId: run.id,
        continuationPolicy: "none",
        addresseeAgentId: supervisor?.id ?? null,
        resolverPolicy: supervisor ? "addressee_or_board" : "board_only",
        title: `超时延期请示 · ${agentName} (${label}, ${remaining}s)`,
        summary: `${agentName} (${agent.role}, ${agent.adapterType}) · ${label}\n\nElapsed ${elapsed}s · Remaining ${remaining}s · Extensions ${used}/${policy.maxExtensions || "∞"}${excerpt ? `\n\nRecent output\n\n> ${excerpt}` : ""}`.slice(0, 1000),
        payload: {
          version: 1,
          supersedeOnUserComment: false,
          questions: [{
            id: QUESTION_ID,
            prompt: "How should this run proceed?",
            selectionMode: "single",
            required: true,
            options: [
              { id: "extend_primary", label: `+${policy.extensionSec}s` },
              { id: "extend_double", label: `+${policy.extensionSec * 2}s` },
              { id: "make_unlimited", label: "本次运行不限时 (Unlimited for this run)" },
              { id: "deny_terminate", label: `拒绝并优雅终止 (Graceful stop in ${policy.graceTerminateSec}s)` },
            ],
          }],
        },
      },
      { systemId: SYSTEM_ACTOR },
      { supersedePendingSiblingInteractions: false },
    );
    if (interaction.status !== "pending") return;
    handle.pending = interaction;
    interactionToRunId.set(interaction.id, run.id);
    if (activeRunTimeoutHandles.get(run.id) !== handle || deps.signal?.aborted || handle.controller.snapshot().expired) return;
    const payload = { issueId: issueRef.id, runId: run.id, agentId: agent.id, interactionId: interaction.id };
    deps.publishLiveEvent({ companyId: run.companyId, type: "heartbeat.run.timeout_extension_requested", payload });
    observe(deps.appendRunEvent({ eventType: "timeout_extension.requested", payload }));
    if (supervisor && interaction.effectiveResolverPolicy !== "human_only") {
      observe(deps.enqueueWakeup(supervisor.id, {
        source: "on_demand",
        triggerDetail: "system",
        reason: "timeout_extension_approval",
        payload,
        idempotencyKey: `timeout-extension-approval:${interaction.id}`,
        requestedByActorType: "system",
        requestedByActorId: SYSTEM_ACTOR,
        contextSnapshot: {
          issueId: supervisor.parentIssueId,
          taskId: supervisor.parentIssueId,
          wakeReason: "timeout_extension_approval",
          timeoutExtensionApproval: payload,
        },
      }));
    }
  }

  const deadlineControl: AdapterDeadlineControl = {
    policy,
    attachController(controller) {
      if (closed) return () => {};
      const handle: ActiveRunTimeoutHandle = {
        deps, policy, controller, pending: null, requesting: null, grantsBeforeAttach: previousGrants, observe,
      };
      activeRunTimeoutHandles.set(run.id, handle);
      if (timeoutMetadata?.unlimited) controller.makeUnlimited();
      return () => {
        if (activeRunTimeoutHandles.get(run.id) === handle) activeRunTimeoutHandles.delete(run.id);
        const snapshot = controller.snapshot();
        previousGrants += snapshot.extensionsGranted;
        const timeout = readRunDeadlineTimeoutMetadata(snapshot, snapshot.expired);
        if (timeout) timeoutMetadata = { ...timeout, extensionsGranted: previousGrants };
        const reason = snapshot.expired && snapshot.lastExtensionOutcome === "timeout_extension_expired"
          ? REQUEST_EXPIRED
          : "The run ended before the timeout extension was answered.";
        observe(Promise.resolve(handle.requesting).then(() => withdrawPending(handle, reason)));
      };
    },
    onApproachingTimeout(snapshot) {
      const handle = activeRunTimeoutHandles.get(run.id);
      if (!handle || !policy.enabled || deps.signal?.aborted || handle.pending || handle.requesting) return;
      if (!hasQuota(handle, snapshot)) {
        observe(deps.appendRunEvent({ eventType: "timeout_extension.max_extensions_reached" }));
        return;
      }
      const progress = deps.getProgressSummary();
      const latestActivityMs = Math.max(snapshot.lastActivityAtMs ?? 0, progress.lastOutputAtMs ?? 0);
      if (latestActivityMs <= 0 || Date.now() - latestActivityMs > policy.activeOutputWindowSec * 1000) {
        const message = "Skipping timeout extension request because the run has no recent output";
        observe(deps.appendRunEvent({ eventType: "timeout_extension.skipped_inactive", level: "info", message }));
        observe(deps.onLog("stderr", `[paperclip] ${message}.\n`));
        return;
      }
      if (!issueRef) return;
      handle.requesting = requestExtension(handle, snapshot, issueRef, progress.excerpt)
        .catch(reportError).finally(() => { handle.requesting = null; });
    },
    onBeforeExpire() {
      const handle = activeRunTimeoutHandles.get(run.id);
      if (handle && !deps.signal?.aborted && (handle.pending || handle.requesting)) {
        handle.controller.denyAndGraceTerminate(policy.graceTerminateSec, "timeout_extension_expired");
      }
    },
    onExpire(snapshot) {
      const handle = activeRunTimeoutHandles.get(run.id);
      if (handle && snapshot.lastExtensionOutcome === "timeout_extension_expired") {
        observe(Promise.resolve(handle.requesting).then(() => withdrawPending(handle, REQUEST_EXPIRED)));
      }
    },
    onSoftWrapUp({ graceSec, reason }) {
      const message = `Timeout extension ${reason === "timeout_extension_denied" ? "denied" : "awaiting a decision at the deadline"}. Wrap up within ${graceSec}s.`;
      observe(deps.onLog("stderr", `[paperclip] ${message}\n`));
      if (reason === "timeout_extension_expired") {
        observe(deps.appendRunEvent({ eventType: "timeout_extension.grace_started", level: "warn", message }));
      }
    },
  };

  return {
    deadlineControl,
    getTimeoutMetadata: () => timeoutMetadata,
    async cleanup() {
      closed = true;
      const handle = activeRunTimeoutHandles.get(run.id);
      if (handle?.deps === deps) {
        activeRunTimeoutHandles.delete(run.id);
        handle.controller.dispose();
        await handle.requesting;
        observe(withdrawPending(handle, "The run ended before the timeout extension was answered."));
      }
      await Promise.all(effects);
    },
  };
}

function requireHandle(companyId: string, runId: string) {
  const handle = activeRunTimeoutHandles.get(runId);
  if (!handle || handle.deps.run.companyId !== companyId) throw conflict("The run no longer has a live timeout");
  liveSnapshot(handle);
  return handle;
}

function assertDecisionAllowed(handle: ActiveRunTimeoutHandle, decision: Decision) {
  const snapshot = liveSnapshot(handle);
  if (snapshot.unlimited) throw conflict("This run already has no timeout");
  if (decision !== "deny" && !hasQuota(handle, snapshot)) throw conflict("This run has reached its timeout extension limit");
  if (decision === "deny" && snapshot.lastExtensionOutcome === "timeout_extension_denied") {
    throw conflict("This run is already wrapping up");
  }
}

export async function applyRunTimeoutExtensionDecision(input: ApplyDecisionInput) {
  const handle = requireHandle(input.companyId, input.runId);
  if (handle.pending && handle.pending.id !== input.interactionId) {
    throw conflict("Resolve the pending timeout extension request first");
  }
  assertDecisionAllowed(handle, input.decision);
  const { controller, deps, policy } = handle;
  const snapshot = input.decision === "extend" ? controller.extendDeadline(input.extraSec ?? policy.extensionSec)
    : input.decision === "unlimited" ? controller.makeUnlimited()
    : controller.denyAndGraceTerminate(policy.graceTerminateSec);
  if (input.interactionId) {
    handle.pending = null;
    interactionToRunId.delete(input.interactionId);
  }
  const denied = input.decision === "deny";
  const eventType = denied ? "timeout_extension.denied" : "timeout_extension.approved";
  const message = denied ? "Timeout extension declined."
    : input.decision === "unlimited" ? "This run now has no timeout."
    : `Run deadline extended to ${Math.round(snapshot.effectiveTimeoutSec * 1000) / 1000}s from execution start.`;
  const payload = {
    runId: input.runId, issueId: deps.issueRef?.id ?? null, agentId: deps.agent.id,
    interactionId: input.interactionId ?? null, action: input.decision, deadlineAtMs: snapshot.deadlineAtMs,
    extensionsGranted: handle.grantsBeforeAttach + snapshot.extensionsGranted,
  };
  deps.publishLiveEvent({
    companyId: input.companyId,
    type: denied ? "heartbeat.run.timeout_extension_denied" : "heartbeat.run.timeout_extended",
    payload,
  });
  handle.observe(deps.appendRunEvent({ eventType, message, payload: {
    ...payload, decidedBy: input.decidedBy?.actorId ?? null, note: input.note ?? null,
  } }));
  if (!denied) handle.observe(deps.onLog("stderr", `[paperclip] ${message}\n`));
  if (input.decidedBy) {
    handle.observe(logActivity(deps.db, {
      companyId: input.companyId,
      ...input.decidedBy,
      action: eventType,
      entityType: "heartbeat_run",
      entityId: input.runId,
      details: payload,
    }));
  }
  if (input.decision === "extend" && !hasQuota(handle, snapshot)) {
    handle.observe(deps.appendRunEvent({ eventType: "timeout_extension.max_extensions_reached", payload }));
  }
  return snapshot;
}

export async function assertLiveTimeoutExtensionResponse(
  interaction: Pick<IssueThreadInteraction, "id" | "companyId" | "sourceRunId">,
  decision: Decision,
) {
  const handle = requireHandle(interaction.companyId, interaction.sourceRunId ?? "");
  await handle.requesting;
  if (interactionToRunId.get(interaction.id) !== interaction.sourceRunId) {
    throw conflict("The timeout extension request is no longer pending");
  }
  assertDecisionAllowed(handle, decision);
}

export function readTimeoutExtensionDecision(optionId: string | undefined): Decision {
  if (optionId && Object.hasOwn(OPTION_ACTIONS, optionId)) return OPTION_ACTIONS[optionId as keyof typeof OPTION_ACTIONS];
  throw unprocessable("Select a timeout extension decision");
}

export async function handleTimeoutExtensionInteractionResponse(
  interaction: IssueThreadInteraction,
  extraSec?: number,
  note?: string,
) {
  if (interaction.kind !== "ask_user_questions" || !interaction.sourceRunId ||
      interactionToRunId.get(interaction.id) !== interaction.sourceRunId) return;
  const handle = activeRunTimeoutHandles.get(interaction.sourceRunId);
  if (!handle || handle.controller.snapshot().expired || handle.controller.snapshot().disposed || handle.deps.signal?.aborted) return;
  const option = interaction.result?.answers.find((answer) => answer.questionId === QUESTION_ID)?.optionIds[0];
  return await applyRunTimeoutExtensionDecision({
    runId: interaction.sourceRunId,
    companyId: interaction.companyId,
    interactionId: interaction.id,
    decision: readTimeoutExtensionDecision(option),
    extraSec: extraSec ?? (option === "extend_double" ? handle.policy.extensionSec * 2 : undefined),
    note,
    decidedBy: interaction.resolvedByAgentId
      ? { actorType: "agent", actorId: interaction.resolvedByAgentId, runId: interaction.resolvedByRunId }
      : interaction.resolvedByUserId ? { actorType: "user", actorId: interaction.resolvedByUserId } : undefined,
  });
}

export async function resolveRunTimeoutExtensionDirect(input: ApplyDecisionInput & { decidedBy: DecisionActor }) {
  const handle = requireHandle(input.companyId, input.runId);
  const { deps } = handle;
  if (input.decidedBy.actorType === "agent") {
    const agentId = input.decidedBy.actorId;
    const [runningAgent] = await deps.db.select({ reportsTo: agents.reportsTo }).from(agents)
      .where(and(eq(agents.id, deps.agent.id), eq(agents.companyId, input.companyId)));
    const supervisor = deps.issueRef && await findSupervisor(deps.db, input.companyId, deps.issueRef.id, deps.agent.id);
    if (agentId === deps.agent.id || (runningAgent?.reportsTo !== agentId && supervisor?.id !== agentId)) {
      throw forbidden("Only the running agent's manager, parent issue assignee, or a board operator can decide");
    }
  }
  await handle.requesting;
  assertDecisionAllowed(handle, input.decision);
  const pending = handle.pending;
  if (input.decidedBy.actorType === "agent" && pending?.effectiveResolverPolicySource === "company_cap" &&
      pending.effectiveResolverPolicy === "human_only") {
    throw forbidden("Company policy reserves this timeout approval for the board");
  }
  if (!pending) {
    if (input.decidedBy.actorType === "agent" && input.decidedBy.runId) {
      await deps.db.transaction(async (tx) => {
        await assertAgentRunWriteAllowed(tx as unknown as Db, input.companyId, {
          agentId: input.decidedBy.actorId, runId: input.decidedBy.runId,
        });
      });
    }
    return applyRunTimeoutExtensionDecision(input);
  }
  const option = input.decision === "extend" ? "extend_primary"
    : input.decision === "unlimited" ? "make_unlimited" : "deny_terminate";
  await issueThreadInteractionService(deps.db).answerQuestions(
    { id: pending.issueId, companyId: input.companyId },
    pending.id,
    { answers: [{ questionId: QUESTION_ID, optionIds: [option] }], summaryMarkdown: input.note ?? null },
    input.decidedBy.actorType === "agent"
      ? { systemId: SYSTEM_ACTOR, agentId: input.decidedBy.actorId, runId: input.decidedBy.runId }
      : { userId: input.decidedBy.actorId },
    { timeoutExtensionExtraSec: input.extraSec },
  );
  return handle.controller.snapshot();
}
