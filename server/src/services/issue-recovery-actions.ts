import { recordChatEscalation } from "./chat-completion-delivery.js";
import { and, desc, eq, inArray, isNull, isNotNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { agents, companies, issues, issueApprovals, approvals, issueThreadInteractions, workflowRuns, heartbeatRuns, issueRecoveryActions, workspaceOperations } from "@paperclipai/db";
import { EXECUTION_RECONCILIATION_CAUSES, resolveExecutiveProxyConfig, isExecutiveProxyActive, type ExecutiveProxyAttention, isUuidLike } from "@paperclipai/shared";
import type {
  IssueRecoveryAction,
  IssueRecoveryActionKind,
  IssueRecoveryActionOwnerType,
  IssueRecoveryActionOutcome,
  IssueRecoveryActionStatus,
} from "@paperclipai/shared";

import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { forbidden } from "../errors.js";
import { issueTreeControlService } from "./issue-tree-control.js";
import type { WakeupOptions } from "./heartbeat/run-preparation.js";
import { isNativeWorkspaceFinalizationOperationActive } from "./workspace-operations.js";

const ACTIVE_RECOVERY_ACTION_STATUSES = ["active", "escalated"] as const satisfies readonly IssueRecoveryActionStatus[];
const MAX_UPSERT_RETRIES = 3;

type IssueRecoveryActionRow = typeof issueRecoveryActions.$inferSelect;
type DbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbOrTransaction = Db | DbTransaction;

function asDatabaseDate(value: string | Date | null) {
  return typeof value === "string" ? new Date(value) : value;
}

function isRecoveryBudgetExhausted(evidence: Record<string, unknown>) {
  const budget = evidence.recoveryBudget;
  return Boolean(
    budget &&
      typeof budget === "object" &&
      !Array.isArray(budget) &&
      (budget as Record<string, unknown>).state === "exhausted",
  );
}

export type UpsertIssueRecoveryActionInput = {
  companyId: string;
  sourceIssueId: string;
  recoveryIssueId?: string | null;
  kind: IssueRecoveryActionKind;
  ownerType?: IssueRecoveryActionOwnerType;
  ownerAgentId?: string | null;
  ownerUserId?: string | null;
  previousOwnerAgentId?: string | null;
  returnOwnerAgentId?: string | null;
  cause: string;
  fingerprint: string;
  evidence?: Record<string, unknown>;
  /** Evidence written only when this upsert creates a new action row. */
  evidenceOnCreate?: Record<string, unknown>;
  nextAction: string;
  wakePolicy?: Record<string, unknown> | null;
  monitorPolicy?: Record<string, unknown> | null;
  maxAttempts?: number | null;
  timeoutAt?: Date | null;
  lastAttemptAt?: Date | null;
  attemptCount?: number;
  // When true, a change of (cause, fingerprint) does not overwrite the active
  // action in place. The service resolves the prior action and inserts a new
  // one. The new failure then gets a distinct recovery identity and a fresh
  // operator notice, and the prior identity stays as a resolved record.
  supersedeOnIdentityChange?: boolean;
  // Rollout compatibility for active pre-policy actions. Refresh their
  // evidence/attempt metadata without silently changing the recorded owner or
  // the wake/monitor contract that made that owner authoritative.
  preserveExistingOwner?: boolean;
};

export type ResolveIssueRecoveryActionInput = {
  companyId: string;
  sourceIssueId: string;
  actionId?: string | null;
  kind?: IssueRecoveryActionKind | null;
  cause?: string | null;
  fingerprint?: string | null;
  status: Extract<IssueRecoveryActionStatus, "resolved" | "cancelled">;
  outcome: IssueRecoveryActionOutcome;
  resolutionNote?: string | null;
};

function toReadModel(row: IssueRecoveryActionRow): IssueRecoveryAction {
  return {
    id: row.id,
    companyId: row.companyId,
    sourceIssueId: row.sourceIssueId,
    recoveryIssueId: row.recoveryIssueId,
    kind: row.kind as IssueRecoveryAction["kind"],
    status: row.status as IssueRecoveryAction["status"],
    ownerType: row.ownerType as IssueRecoveryAction["ownerType"],
    ownerAgentId: row.ownerAgentId,
    ownerUserId: row.ownerUserId,
    previousOwnerAgentId: row.previousOwnerAgentId,
    returnOwnerAgentId: row.returnOwnerAgentId,
    cause: row.cause,
    fingerprint: row.fingerprint,
    evidence: row.evidence,
    nextAction: row.nextAction,
    wakePolicy: row.wakePolicy,
    monitorPolicy: row.monitorPolicy,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    timeoutAt: row.timeoutAt,
    lastAttemptAt: row.lastAttemptAt,
    outcome: row.outcome as IssueRecoveryAction["outcome"],
    resolutionNote: row.resolutionNote,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function isUniqueRecoveryActionConflict(error: unknown) {
  const maybe = error as { code?: string; constraint?: string; message?: string } | null;
  return Boolean(
    maybe &&
      maybe.code === "23505" &&
      (
        maybe.constraint === "issue_recovery_actions_active_source_uq" ||
        maybe.constraint === "issue_recovery_actions_active_fingerprint_uq" ||
        typeof maybe.message === "string" && (
          maybe.message.includes("issue_recovery_actions_active_source_uq") ||
          maybe.message.includes("issue_recovery_actions_active_fingerprint_uq")
        )
      ),
  );
}

export function issueRecoveryActionService(db: Db) {
  const upsertQueues = new Map<string, Promise<void>>();

  async function runExclusiveUpsert<T>(
    input: UpsertIssueRecoveryActionInput,
    task: () => Promise<T>,
  ): Promise<T> {
    const key = `${input.companyId}:${input.sourceIssueId}`;
    const previous = upsertQueues.get(key) ?? Promise.resolve();
    let release: () => void = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = previous.catch(() => undefined).then(() => current);
    upsertQueues.set(key, next);

    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (upsertQueues.get(key) === next) {
        upsertQueues.delete(key);
      }
    }
  }

  // Coordinator retries reuse the original native run. They are not legacy
  // scheduled retries, and workspace export can run while the heartbeat still
  // records its earlier failure. Project their actual activity for every reader.
  async function projectNativeRunActivity(
    companyId: string,
    actions: IssueRecoveryAction[],
    dbOrTx: DbOrTransaction,
  ) {
    const nativeActions = actions.filter((action) => action.wakePolicy?.kind === "resume_native_run");
    for (const action of nativeActions) action.nativeRunActivity = null;
    const runIds = [...new Set(nativeActions.flatMap((action) => {
      const runId = action.wakePolicy?.runId;
      return typeof runId === "string" && isUuidLike(runId) ? [runId] : [];
    }))];
    if (runIds.length === 0) return;
    const activity = await dbOrTx.select({
      runId: heartbeatRuns.id,
      issueId: heartbeatRuns.nativeIssueId,
      status: heartbeatRuns.status,
      finishedAt: heartbeatRuns.finishedAt,
      workspaceOperationId: workspaceOperations.id,
    }).from(heartbeatRuns).leftJoin(workspaceOperations, and(
      eq(workspaceOperations.companyId, heartbeatRuns.companyId),
      eq(workspaceOperations.heartbeatRunId, heartbeatRuns.id),
      eq(workspaceOperations.issueId, heartbeatRuns.nativeIssueId),
      eq(workspaceOperations.phase, "workspace_finalize"),
      eq(workspaceOperations.status, "running"),
      isNull(workspaceOperations.finishedAt),
      sql`${workspaceOperations.metadata}->>'owningService' = 'native_workspace_finalizer'`,
    )).where(and(
      eq(heartbeatRuns.companyId, companyId),
      eq(heartbeatRuns.runtimeMode, "native"),
      inArray(heartbeatRuns.id, runIds),
      or(
        and(inArray(heartbeatRuns.status, ["queued", "running"]), isNull(heartbeatRuns.finishedAt)),
        isNotNull(workspaceOperations.id),
      ),
    )).orderBy(desc(workspaceOperations.startedAt));
    const activityByRun = new Map<string, (typeof activity)[number]>();
    for (const row of activity) {
      const liveOperation = row.workspaceOperationId && row.issueId
        && isNativeWorkspaceFinalizationOperationActive({
          operationId: row.workspaceOperationId, companyId, runId: row.runId, issueId: row.issueId,
        });
      const liveHeartbeat = ["queued", "running"].includes(row.status) && row.finishedAt === null;
      if (!liveHeartbeat && !liveOperation) continue;
      const projected = { ...row, workspaceOperationId: liveOperation ? row.workspaceOperationId : null };
      if (!activityByRun.has(row.runId) || (!activityByRun.get(row.runId)?.workspaceOperationId && liveOperation)) {
        activityByRun.set(row.runId, projected);
      }
    }
    for (const action of nativeActions) {
      const row = activityByRun.get(String(action.wakePolicy?.runId).toLowerCase());
      if (!row || row.issueId !== action.sourceIssueId) continue;
      action.nativeRunActivity = {
        runId: row.runId,
        status: row.workspaceOperationId || row.status === "running" ? "running" : "queued",
        workspaceOperationId: row.workspaceOperationId,
      };
    }
  }

  async function getActiveForIssue(
    companyId: string,
    sourceIssueId: string,
    dbOrTx: DbOrTransaction = db,
  ): Promise<IssueRecoveryAction | null> {
    const row = await dbOrTx
      .select()
      .from(issueRecoveryActions)
      .where(
        and(
          eq(issueRecoveryActions.companyId, companyId),
          eq(issueRecoveryActions.sourceIssueId, sourceIssueId),
          inArray(issueRecoveryActions.status, [...ACTIVE_RECOVERY_ACTION_STATUSES]),
        ),
      )
      .orderBy(desc(issueRecoveryActions.updatedAt))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (!row) return null;
    const action = toReadModel(row);
    await projectNativeRunActivity(companyId, [action], dbOrTx);
    return action;
  }

  async function listActiveForIssues(companyId: string, sourceIssueIds: string[]) {
    if (sourceIssueIds.length === 0) return new Map<string, IssueRecoveryAction>();
    const rows = await db
      .select()
      .from(issueRecoveryActions)
      .where(
        and(
          eq(issueRecoveryActions.companyId, companyId),
          inArray(issueRecoveryActions.sourceIssueId, [...new Set(sourceIssueIds)]),
          inArray(issueRecoveryActions.status, [...ACTIVE_RECOVERY_ACTION_STATUSES]),
        ),
      )
      .orderBy(desc(issueRecoveryActions.updatedAt));
    const result = new Map<string, IssueRecoveryAction>();
    for (const row of rows) {
      if (!result.has(row.sourceIssueId)) result.set(row.sourceIssueId, toReadModel(row));
    }
    await projectNativeRunActivity(companyId, [...result.values()], db);
    return result;
  }

  async function retryUpsertSourceScoped(
    input: UpsertIssueRecoveryActionInput,
    retryCount: number,
    error?: unknown,
  ): Promise<IssueRecoveryAction> {
    if (retryCount >= MAX_UPSERT_RETRIES) {
      if (error) throw error;
      throw new Error(
        `Failed to upsert active recovery action for issue ${input.sourceIssueId} after ${MAX_UPSERT_RETRIES} retries`,
      );
    }
    return upsertSourceScopedUnlocked(input, retryCount + 1);
  }

  function buildInsertValues(
    input: UpsertIssueRecoveryActionInput,
    ownerType: IssueRecoveryActionOwnerType,
    now: Date,
  ) {
    return {
      companyId: input.companyId,
      sourceIssueId: input.sourceIssueId,
      recoveryIssueId: input.recoveryIssueId ?? null,
      kind: input.kind,
      status: "active" as const,
      ownerType,
      ownerAgentId: input.ownerAgentId ?? null,
      ownerUserId: input.ownerUserId ?? null,
      previousOwnerAgentId: input.previousOwnerAgentId ?? null,
      returnOwnerAgentId: input.returnOwnerAgentId ?? null,
      cause: input.cause,
      fingerprint: input.fingerprint,
      evidence: {
        ...(input.evidence ?? {}),
        ...(input.evidenceOnCreate ?? {}),
      },
      nextAction: input.nextAction,
      wakePolicy: input.wakePolicy ?? null,
      monitorPolicy: input.monitorPolicy ?? null,
      attemptCount: input.attemptCount ?? 1,
      maxAttempts: input.maxAttempts ?? null,
      timeoutAt: input.timeoutAt ?? null,
      lastAttemptAt: input.lastAttemptAt ?? now,
    };
  }

  // Resolve the prior active action, then insert a new one in one transaction.
  // The prior identity stays as a cancelled record and the new failure gets a
  // fresh action row with its own id. The partial unique index on the active
  // status stays satisfied because only the new row is active at commit.
  async function supersedePriorAndInsert(
    input: UpsertIssueRecoveryActionInput,
    priorActionId: string,
    ownerType: IssueRecoveryActionOwnerType,
    now: Date,
    retryCount: number,
  ): Promise<IssueRecoveryAction> {
    try {
      const created = await db.transaction(async (tx) => {
        const [superseded] = await tx
          .update(issueRecoveryActions)
          .set({
            status: "cancelled",
            outcome: "cancelled",
            resolutionNote: "A new failure with a different identity superseded this recovery action.",
            resolvedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(issueRecoveryActions.id, priorActionId),
              inArray(issueRecoveryActions.status, [...ACTIVE_RECOVERY_ACTION_STATUSES]),
            ),
          )
          .returning();
        // Another writer resolved the prior action first. Abort and retry the
        // whole upsert so the retry reads the current active state.
        if (!superseded) return null;
        const [row] = await tx
          .insert(issueRecoveryActions)
          .values(buildInsertValues(input, ownerType, now))
          .returning();
        return row ?? null;
      });
      if (!created) return retryUpsertSourceScoped(input, retryCount);
      return toReadModel(created);
    } catch (error) {
      if (!isUniqueRecoveryActionConflict(error)) throw error;
      return retryUpsertSourceScoped(input, retryCount, error);
    }
  }

  async function upsertSourceScopedUnlocked(
    input: UpsertIssueRecoveryActionInput,
    retryCount = 0,
  ): Promise<IssueRecoveryAction> {
    const existing = await getActiveForIssue(input.companyId, input.sourceIssueId);
    const now = new Date();
    const ownerType = input.ownerType ?? (input.ownerAgentId ? "agent" : "board");
    if (existing) {
      if (input.evidence?.executiveProxy === true) return existing;
      if (existing.evidence?.executiveProxy === true) {
        if (EXECUTION_RECONCILIATION_CAUSES.some(cause => cause === input.cause)) {
          return (await escalateProxy(input.companyId, input.sourceIssueId,
            `Independent infrastructure recovery requires board attention: ${input.cause}`, {}, existing.id)) ?? existing;
        }
        return existing;
      }
      // A distinct failure identity must not overwrite the active action of a
      // prior identity. Resolve the prior action and insert a new one, so the
      // operator gets a new notice for the new failure.
      if (
        input.supersedeOnIdentityChange &&
        (existing.cause !== input.cause || existing.fingerprint !== input.fingerprint)
      ) {
        return supersedePriorAndInsert(input, existing.id, ownerType, now, retryCount);
      }
      // `maxAttempts` is an execution budget, not display metadata. Once the
      // same recovery identity consumes it, retain one inspectable board-owned
      // action but remove every automatic wake/monitor path. Repeated sweep or
      // finalizer writes then become idempotent instead of silently advancing
      // beyond the advertised cap. A distinct identity can still supersede the
      // exhausted action through the branch above.
      if (isRecoveryBudgetExhausted(existing.evidence ?? {})) {
        return existing;
      }
      const nextAttemptCount =
        input.attemptCount ?? existing.attemptCount + 1;
      const effectiveMaxAttempts = input.preserveExistingOwner
        ? existing.maxAttempts
        : input.maxAttempts === undefined
          ? existing.maxAttempts
          : input.maxAttempts;
      if (
        effectiveMaxAttempts !== null &&
        nextAttemptCount >= effectiveMaxAttempts
      ) {
        const attemptsUsed = Math.max(
          existing.attemptCount,
          Math.min(nextAttemptCount, effectiveMaxAttempts),
        );
        const [exhausted] = await db
          .update(issueRecoveryActions)
          .set({
            status: "escalated",
            ownerType: "board",
            ownerAgentId: null,
            ownerUserId: null,
            previousOwnerAgentId:
              existing.ownerAgentId ?? existing.previousOwnerAgentId,
            returnOwnerAgentId:
              input.returnOwnerAgentId ??
              existing.returnOwnerAgentId ??
              existing.ownerAgentId,
            evidence: {
              ...(existing.evidence ?? {}),
              ...(input.evidence ?? {}),
              recoveryBudget: {
                state: "exhausted",
                attemptsUsed,
                maxAttempts: effectiveMaxAttempts,
                exhaustedAt: now.toISOString(),
                cause: existing.cause,
                fingerprint: existing.fingerprint,
              },
            },
            nextAction:
              `Automatic recovery exhausted after ${attemptsUsed}/${effectiveMaxAttempts} attempts. ` +
              "Review the infrastructure failure and explicitly choose a replacement run or provider configuration.",
            wakePolicy: null,
            monitorPolicy: null,
            attemptCount: attemptsUsed,
            maxAttempts: effectiveMaxAttempts,
            timeoutAt: null,
            lastAttemptAt: input.lastAttemptAt ?? now,
            outcome: "escalated",
            resolutionNote: null,
            resolvedAt: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(issueRecoveryActions.id, existing.id),
              inArray(issueRecoveryActions.status, [
                ...ACTIVE_RECOVERY_ACTION_STATUSES,
              ]),
            ),
          )
          .returning();
        if (!exhausted) {
          return retryUpsertSourceScoped(input, retryCount);
        }
        return toReadModel(exhausted);
      }
      const [updated] = await db
        .update(issueRecoveryActions)
        .set({
          recoveryIssueId: input.preserveExistingOwner
            ? existing.recoveryIssueId
            : input.recoveryIssueId ?? null,
          kind: input.preserveExistingOwner ? existing.kind : input.kind,
          status: input.preserveExistingOwner ? existing.status : "active",
          ownerType: input.preserveExistingOwner ? existing.ownerType : ownerType,
          ownerAgentId: input.preserveExistingOwner
            ? existing.ownerAgentId
            : input.ownerAgentId ?? null,
          ownerUserId: input.preserveExistingOwner
            ? existing.ownerUserId
            : input.ownerUserId ?? null,
          previousOwnerAgentId: input.preserveExistingOwner
            ? existing.previousOwnerAgentId
            : input.previousOwnerAgentId ?? existing.previousOwnerAgentId,
          returnOwnerAgentId: input.preserveExistingOwner
            ? existing.returnOwnerAgentId
            : input.returnOwnerAgentId ?? existing.returnOwnerAgentId,
          cause: input.preserveExistingOwner ? existing.cause : input.cause,
          fingerprint: input.preserveExistingOwner ? existing.fingerprint : input.fingerprint,
          evidence: input.preserveExistingOwner
            ? {
              ...(existing.evidence ?? {}),
              ...(input.evidence ?? {}),
            }
            : input.evidence ?? existing.evidence,
          nextAction: input.preserveExistingOwner ? existing.nextAction : input.nextAction,
          wakePolicy: input.preserveExistingOwner
            ? existing.wakePolicy
            : input.wakePolicy ?? null,
          monitorPolicy: input.preserveExistingOwner
            ? existing.monitorPolicy
            : input.monitorPolicy ?? null,
          attemptCount: nextAttemptCount,
          maxAttempts: input.preserveExistingOwner
            ? existing.maxAttempts
            : input.maxAttempts === undefined
              ? existing.maxAttempts
              : input.maxAttempts,
          timeoutAt: input.preserveExistingOwner
            ? asDatabaseDate(existing.timeoutAt)
            : input.timeoutAt ?? null,
          lastAttemptAt: input.preserveExistingOwner
            ? asDatabaseDate(existing.lastAttemptAt)
            : input.lastAttemptAt ?? now,
          outcome: input.preserveExistingOwner ? existing.outcome : null,
          resolutionNote: input.preserveExistingOwner ? existing.resolutionNote : null,
          resolvedAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(issueRecoveryActions.id, existing.id),
            inArray(issueRecoveryActions.status, [...ACTIVE_RECOVERY_ACTION_STATUSES]),
          ),
        )
        .returning();
      if (!updated) {
        return retryUpsertSourceScoped(input, retryCount);
      }
      return toReadModel(updated!);
    }

    try {
      const [created] = await db
        .insert(issueRecoveryActions)
        .values(buildInsertValues(input, ownerType, now))
        .returning();
      return toReadModel(created!);
    } catch (error) {
      if (!isUniqueRecoveryActionConflict(error)) throw error;
      return retryUpsertSourceScoped(input, retryCount, error);
    }
  }

  async function upsertSourceScoped(
    input: UpsertIssueRecoveryActionInput,
  ): Promise<IssueRecoveryAction> {
    return runExclusiveUpsert(input, () => upsertSourceScopedUnlocked(input));
  }

  async function resolveActiveForIssue(
    input: ResolveIssueRecoveryActionInput,
    dbOrTx: DbOrTransaction = db,
  ): Promise<IssueRecoveryAction | null> {
    const now = new Date();
    const predicates = [
      eq(issueRecoveryActions.companyId, input.companyId),
      eq(issueRecoveryActions.sourceIssueId, input.sourceIssueId),
      inArray(issueRecoveryActions.status, [...ACTIVE_RECOVERY_ACTION_STATUSES]),
    ];
    if (input.actionId) {
      predicates.push(eq(issueRecoveryActions.id, input.actionId));
    }
    if (input.kind) {
      predicates.push(eq(issueRecoveryActions.kind, input.kind));
    }
    if (input.cause) {
      predicates.push(eq(issueRecoveryActions.cause, input.cause));
    }
    if (input.fingerprint) {
      predicates.push(eq(issueRecoveryActions.fingerprint, input.fingerprint));
    }

    const [updated] = await dbOrTx
      .update(issueRecoveryActions)
      .set({
        status: input.status,
        outcome: input.outcome,
        resolutionNote: input.resolutionNote ?? null,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(and(...predicates))
      .returning();

    return updated ? toReadModel(updated) : null;
  }

  async function escalateProxy(companyId: string, sourceIssueId: string, reason: string,
    actor: { agentId?: string | null; userId?: string | null } = {}, actionId?: string) {
    const publications: ActivityPublication[] = [];
    const result = await db.transaction(async tx => {
      const [current] = await tx.select().from(issueRecoveryActions).where(and(
        eq(issueRecoveryActions.companyId, companyId), eq(issueRecoveryActions.sourceIssueId, sourceIssueId),
        inArray(issueRecoveryActions.status, ["active", "escalated"]),
        ...(actionId ? [eq(issueRecoveryActions.id, actionId)] : []),
      )).for("update");
      if (!current || current.evidence?.executiveProxy !== true) return null;
      if (actor.agentId && (current.ownerType !== "agent" || current.ownerAgentId !== actor.agentId)) {
        throw forbidden("Only the handling proxy may escalate this recovery action");
      }
      if (current.status === "escalated") return toReadModel(current);
      const now = new Date();
      const [row] = await tx.update(issueRecoveryActions).set({
        status: "escalated", ownerType: "board", ownerAgentId: null, ownerUserId: null,
        previousOwnerAgentId: current.ownerAgentId, outcome: "escalated",
        evidence: { ...current.evidence, escalationReason: reason, escalatedAt: now.toISOString() },
        nextAction: reason, wakePolicy: null, monitorPolicy: null, updatedAt: now,
      }).where(eq(issueRecoveryActions.id, current.id)).returning();
      await logActivity(tx as unknown as Db, { companyId, actorType: actor.agentId ? "agent" : actor.userId ? "user" : "system",
        actorId: actor.agentId ?? actor.userId ?? "executive-proxy", action: "issue.proxy_escalated",
        entityType: "issue", entityId: sourceIssueId, details: { recoveryActionId: current.id, escalationReason: reason } }, publications);
      await recordChatEscalation(tx, { companyId, issueId: sourceIssueId, eventId: `recovery:${current.id}`, summary: reason, attempts: current.attemptCount });
      return toReadModel(row!);
    });
    for (const publication of publications) publishActivity(publication);
    return result;
  }

  async function handleProxyEvent(input: { companyId: string; issueId: string; agentId: string | null;
    event: "failed" | "timed_out" | "blocked" | "succeeded" | "closed"; eventId: string; cause?: string; occurredAt?: Date },
    wake: (agentId: string, options: WakeupOptions) => Promise<unknown>) {
    const context = await loadExecutiveProxyContext(db, input.companyId);
    if (!context.config.enabled) return null;
    const current = await getActiveForIssue(input.companyId, input.issueId);
    if (current?.evidence?.executiveProxy === true && input.occurredAt
      && input.occurredAt.getTime() < new Date(current.createdAt).getTime()
      && current.evidence.sourceEventId !== input.eventId) return current;
    if (input.event === "closed" || input.event === "succeeded") {
      if (current?.evidence?.executiveProxy === true && (input.event === "closed" || current.returnOwnerAgentId === input.agentId)) {
        if (input.event === "succeeded") {
          const [issue] = await db.select().from(issues).where(and(eq(issues.id, input.issueId), eq(issues.companyId, input.companyId)));
          if (issue?.status === "blocked") return current;
        }
        return resolveActiveForIssue({ companyId: input.companyId, sourceIssueId: input.issueId, actionId: current.id,
          status: "resolved", outcome: "restored", resolutionNote: "Original employee succeeded or task closed" });
      }
      return null;
    }
    const [issue] = await db.select().from(issues).where(and(eq(issues.id, input.issueId), eq(issues.companyId, input.companyId)));
    if (!issue || ["done", "cancelled"].includes(issue.status)) return null;
    // Personal conversations and explicit human-owned blockers retain their existing owner.
    if (issue.conversationAgentId || issue.unblockDescriptor?.owner === "board"
      || typeof issue.unblockDescriptor?.owner === "object" && "userId" in issue.unblockDescriptor.owner) return null;
    const stopped = await executiveProxyIssueStopped(db, input.companyId, input.issueId);
    if (!context.active || stopped || input.agentId === context.config.proxyAgentId) {
      if (current?.evidence?.executiveProxy === true) return escalateProxy(input.companyId, input.issueId,
        stopped ? "Task or workflow paused by user" : "Proxy unavailable or cannot diagnose itself", {}, current.id);
      return null;
    }
    if (current?.evidence?.executiveProxy === true && current.status === "active" && current.timeoutAt
      && new Date(current.timeoutAt).getTime() <= Date.now()) {
      return escalateProxy(input.companyId, input.issueId, "Proxy diagnosis timed out", {}, current.id);
    }
    if (!input.agentId) return null;
    if (!(input.event === "blocked" ? context.config.autoHandleBlocked : context.config.autoHandleFailures)) return null;
    const dispatchProxy = async (action: IssueRecoveryAction) => {
      try {
        if (issue.visibility === "private") {
          const { ensureAssignmentIssueAccessGrant } = await import("./issues.js");
          await db.transaction(tx => ensureAssignmentIssueAccessGrant(tx,
            { ...issue, assigneeAgentId: context.config.proxyAgentId, assigneeUserId: null }, null, {}));
        }
        await wake(context.config.proxyAgentId!, proxyWake(action));
        return action;
      } catch {
        return escalateProxy(input.companyId, input.issueId, "Proxy diagnosis delivery failed; board intervention required", {}, action.id);
      }
    };
    if (current?.evidence?.executiveProxy === true && current.returnOwnerAgentId === input.agentId
      && input.event !== "blocked" && current.evidence.sourceEventId !== input.eventId) {
      const failures = Array.isArray(current.evidence.proxyFailedEmployeeRunIds) ? current.evidence.proxyFailedEmployeeRunIds as string[] : [];
      if (failures.includes(input.eventId) || current.status === "escalated") return current;
      // Count distinct failed employee runs after proxy diagnosis, never cleanup lease retries.
      const [updated] = await db.update(issueRecoveryActions).set({
        attemptCount: sql`${issueRecoveryActions.attemptCount} + 1`,
        evidence: sql`jsonb_set(${issueRecoveryActions.evidence}, '{proxyFailedEmployeeRunIds}', coalesce(${issueRecoveryActions.evidence}->'proxyFailedEmployeeRunIds', '[]'::jsonb) || ${JSON.stringify([input.eventId])}::jsonb)`,
        lastAttemptAt: new Date(), updatedAt: new Date(),
      }).where(and(eq(issueRecoveryActions.id, current.id), eq(issueRecoveryActions.status, "active"),
        sql`${issueRecoveryActions.attemptCount} < coalesce(${issueRecoveryActions.maxAttempts}, 2)`,
        sql`not (coalesce(${issueRecoveryActions.evidence}->'proxyFailedEmployeeRunIds', '[]'::jsonb) @> ${JSON.stringify([input.eventId])}::jsonb)`)).returning();
      if (!updated) return current;
      if (updated.attemptCount >= (updated.maxAttempts ?? 2)) return escalateProxy(input.companyId, input.issueId, "Proxy attempt budget exhausted", {}, updated.id);
      return dispatchProxy(toReadModel(updated));
    }
    // An infrastructure action owns its native cleanup contract. Never replace or consume that budget.
    if (current && current.evidence?.executiveProxy !== true) return null;
    if (current) return current;
    const action = await upsertSourceScoped({ companyId: input.companyId, sourceIssueId: input.issueId,
      kind: "issue_graph_liveness", cause: input.cause ?? input.event,
      fingerprint: `executive-proxy:${input.issueId}:${input.agentId}:${input.cause ?? input.event}`,
      ownerType: "agent", ownerAgentId: context.config.proxyAgentId, returnOwnerAgentId: input.agentId,
      evidence: { executiveProxy: true, sourceEventId: input.eventId, sourceAgentId: input.agentId,
        sourceEvent: input.event, proxyFailedEmployeeRunIds: [], retryDomain: "executive_proxy_diagnosis" },
      attemptCount: 0, maxAttempts: context.config.maxProxyAttempts, timeoutAt: new Date(Date.now() + 30 * 60_000),
      nextAction: "Diagnose employee failure; resolve it or explicitly escalate to the board",
    });
    if (action.evidence?.executiveProxy === true && action.status === "active" && action.ownerAgentId === context.config.proxyAgentId) {
      await logActivity(db, { companyId: input.companyId, actorType: "system", actorId: "executive-proxy",
        action: "issue.proxy_handling", entityType: "issue", entityId: input.issueId, details: { recoveryActionId: action.id } });
      return dispatchProxy(action);
    }
    return action;
  }

  async function sweepExecutiveProxyTimeouts(now = new Date()) {
    const expired = await db.select({ companyId: issueRecoveryActions.companyId,
      issueId: issueRecoveryActions.sourceIssueId, actionId: issueRecoveryActions.id }).from(issueRecoveryActions)
      .innerJoin(companies, eq(companies.id, issueRecoveryActions.companyId)).where(and(
        eq(issueRecoveryActions.status, "active"),
        sql`${issueRecoveryActions.evidence}->>'executiveProxy' = 'true'`,
        sql`${companies.interactionResolverGovernance}->'executiveProxy'->>'enabled' = 'true'`,
        lte(issueRecoveryActions.timeoutAt, now),
      ));
    for (const action of expired) {
      await escalateProxy(action.companyId, action.issueId, "Proxy diagnosis timed out", {}, action.actionId);
    }
    return expired.length;
  }

  return {
    sweepExecutiveProxyTimeouts,
    escalateProxy,
    handleProxyEvent,
    getActiveForIssue,
    listActiveForIssues,
    resolveActiveForIssue,
    upsertSourceScoped,
  };
}

export { toReadModel as issueRecoveryActionReadModel };

function proxyWake(action: IssueRecoveryAction): WakeupOptions {
  return { source: "automation", triggerDetail: "system", reason: "executive_proxy_recovery",
    idempotencyKey: `executive-proxy:${action.id}:${action.attemptCount}`,
    payload: { issueId: action.sourceIssueId, recoveryActionId: action.id }, requestedByActorType: "system",
    contextSnapshot: { issueId: action.sourceIssueId, recoveryActionId: action.id, executiveProxyActionId: action.id, executiveProxy: true,
      recoveryIntent: "diagnose", sourceAgentId: action.returnOwnerAgentId, allowDeliverableWork: false } };
}

export async function loadExecutiveProxyContext(db: Pick<Db, "select">, companyId: string) {
  const [company] = await db.select({ governance: companies.interactionResolverGovernance, status: companies.status })
    .from(companies).where(eq(companies.id, companyId));
  const config = resolveExecutiveProxyConfig(company?.governance);
  const [agent] = config.enabled && config.proxyAgentId ? await db.select({ id: agents.id, status: agents.status })
    .from(agents).where(and(eq(agents.companyId, companyId), eq(agents.id, config.proxyAgentId))) : [];
  return { config, active: company?.status === "active" && isExecutiveProxyActive(company?.governance, agent) };
}

export async function executiveProxyIssueStopped(db: Db, companyId: string, issueId: string) {
  if (await issueTreeControlService(db).getActivePauseHoldGate(companyId, issueId)) return true;
  const [workflow] = await db.select({ id: workflowRuns.id }).from(workflowRuns).where(and(
    eq(workflowRuns.companyId, companyId), inArray(workflowRuns.status, ["paused", "waiting_human", "cancelled"]),
    sql`(${workflowRuns.issueId} = ${issueId} or ${workflowRuns.id}::text in (
      with recursive ancestry as (
        select id, parent_id, origin_id from issues where id = ${issueId} and company_id = ${companyId}
        union select p.id, p.parent_id, p.origin_id from issues p join ancestry c on p.id = c.parent_id where p.company_id = ${companyId}
      ) select origin_id from ancestry))`,
  )).limit(1);
  return !!workflow;
}

export function projectExecutiveProxyAttention(input: {
  enabled: boolean; active: boolean; proxyAgentId: string | null;
  action?: IssueRecoveryAction | null; stopped?: boolean; humanOnly?: boolean;
}): ExecutiveProxyAttention | null {
  if (!input.enabled) return null;
  const action = input.action?.evidence?.executiveProxy === true ? input.action : null;
  const expired = !!action?.timeoutAt && new Date(action.timeoutAt).getTime() <= Date.now();
  const escalated = action?.status === "escalated" || expired;
  const handling = input.active && !input.stopped && !input.humanOnly && action?.status === "active"
    && action.ownerAgentId === input.proxyAgentId && !expired;
  return { handlingState: input.humanOnly ? "direct_board" : escalated ? "escalated_to_board" : handling ? "proxy_handling" : "direct_board",
    decisionTier: input.humanOnly || escalated ? "L2" : "L1", handlingAgentId: handling ? input.proxyAgentId : null,
    recoveryActionId: action?.id ?? null, proxyAttemptCount: action?.attemptCount,
    proxyMaxAttempts: action?.maxAttempts ?? undefined,
    escalatedAt: action?.evidence?.escalatedAt as string | undefined ?? (expired ? action?.timeoutAt : null),
    escalationReason: action?.evidence?.escalationReason as string | undefined ?? (expired ? "Proxy diagnosis timed out" : null) };
}

/** Shared issue/run projection, so the same incident has the same attention state. */
export async function executiveProxyAttentionForIssues(db: Db, companyId: string, issueIds: string[], stoppedIssueIds?: Set<string>) {
  const result = new Map<string, ExecutiveProxyAttention>();
  const context = await loadExecutiveProxyContext(db, companyId);
  if (!context.config.enabled || !issueIds.length) return result;
  const service = issueRecoveryActionService(db);
  const actions = await service.listActiveForIssues(companyId, issueIds);
  const pending = await db.select({ issueId: issueThreadInteractions.issueId, policy: issueThreadInteractions.effectiveResolverPolicy,
    addresseeAgentId: issueThreadInteractions.addresseeAgentId, kind: issueThreadInteractions.kind, payload: issueThreadInteractions.payload }).from(issueThreadInteractions).where(and(
    eq(issueThreadInteractions.companyId, companyId), inArray(issueThreadInteractions.issueId, issueIds), eq(issueThreadInteractions.status, "pending")));
  const sourceIssues = await db.select({ id: issues.id, status: issues.status, unblockDescriptor: issues.unblockDescriptor })
    .from(issues).where(and(eq(issues.companyId, companyId), inArray(issues.id, issueIds)));
  const sourceById = new Map(sourceIssues.map(issue => [issue.id, issue]));
  const formalApprovals = await db.select({ issueId: issueApprovals.issueId }).from(issueApprovals)
    .innerJoin(approvals, and(eq(approvals.id, issueApprovals.approvalId), eq(approvals.companyId, companyId)))
    .where(and(eq(issueApprovals.companyId, companyId), inArray(issueApprovals.issueId, issueIds),
      inArray(approvals.status, ["pending", "revision_requested"])));
  const workflows = await db.select({ nodes: workflowRuns.nodes, snapshot: workflowRuns.snapshot }).from(workflowRuns)
    .where(and(eq(workflowRuns.companyId, companyId), inArray(workflowRuns.status, ["running", "waiting_human", "paused"])));
  const humanIssueIds = new Set(formalApprovals.map(row => row.issueId));
  for (const issue of sourceIssues) {
    const owner = issue.unblockDescriptor?.owner;
    if (owner === "board" || typeof owner === "object" && "userId" in owner) humanIssueIds.add(issue.id);
  }
  for (const workflow of workflows) {
    for (const [nodeId, node] of Object.entries(workflow.nodes)) {
      if (node.issueId && node.status === "running" && workflow.snapshot.definition.nodes.some(n => n.id === nodeId && n.kind === "approval")) {
        humanIssueIds.add(node.issueId);
      }
    }
  }
  for (const issueId of issueIds) {
    let action = actions.get(issueId);
    const stopped = stoppedIssueIds ? stoppedIssueIds.has(issueId) : await executiveProxyIssueStopped(db, companyId, issueId);
    if (action?.evidence?.executiveProxy === true && ["done", "cancelled"].includes(sourceById.get(issueId)?.status ?? "")) {
      await service.resolveActiveForIssue({ companyId, sourceIssueId: issueId, actionId: action.id,
        status: "resolved", outcome: "restored", resolutionNote: "Source task closed" });
      action = undefined;
    }
    if (action?.evidence?.executiveProxy === true && action.status === "active" &&
      (!context.active || stopped || action.timeoutAt && new Date(action.timeoutAt).getTime() <= Date.now())) {
      action = await service.escalateProxy(companyId, issueId, stopped ? "Task or workflow paused by user" :
        !context.active ? "Proxy agent unavailable" : "Proxy diagnosis timed out", {}, action.id) ?? action;
    }
    const interactions = pending.filter(row => row.issueId === issueId);
    const humanOnly = humanIssueIds.has(issueId) || interactions.some(row => ["human_only", "board_only"].includes(row.policy)
      || row.kind === "request_confirmation" && !!row.payload && typeof row.payload === "object"
        && (("toolAction" in row.payload && row.payload.toolAction !== undefined)
          || ("secretProposal" in row.payload && row.payload.secretProposal !== undefined)));
    const attention = projectExecutiveProxyAttention({ enabled: true, active: context.active,
      proxyAgentId: context.config.proxyAgentId, action, stopped, humanOnly })!;
    if (!action && !humanOnly && context.active && !stopped && interactions.length > 0 &&
      interactions.every(row => row.addresseeAgentId === context.config.proxyAgentId)) {
      attention.handlingState = "proxy_handling"; attention.handlingAgentId = context.config.proxyAgentId;
    }
    result.set(issueId, attention);
  }
  return result;
}
