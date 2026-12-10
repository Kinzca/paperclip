import { createRunDeadlineController } from "@paperclipai/adapter-utils/deadline-controller";
import type { Db } from "@paperclipai/db";
import type { AskUserQuestionsInteraction, CreateIssueThreadInteractionInput } from "@paperclipai/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readableTimeoutProgress,
  applyRunTimeoutExtensionDecision,
  createRunTimeoutExtensionSession,
  handleTimeoutExtensionInteractionResponse,
  resolveRunTimeoutExtensionDirect,
} from "./run-timeout-extension.js";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  withdrawInteraction: vi.fn(),
  answerQuestions: vi.fn(),
  invokable: vi.fn(),
  activity: vi.fn(),
}));
vi.mock("./issue-thread-interactions.js", () => ({ issueThreadInteractionService: () => mocks }));
vi.mock("./agent-invokability.js", () => ({ evaluateAgentInvokabilityFromDb: mocks.invokable }));
vi.mock("./activity-log.js", () => ({ logActivity: mocks.activity }));

const supervisor = { id: "supervisor", parentIssueId: "parent" };
const board = { actorType: "user", actorId: "board" } as const;
const issueRef = { id: "issue", identifier: "WORK-1" };
const run = { id: "run", companyId: "company", startedAt: null };
const agent = { id: "agent", name: "Worker", role: "engineer", adapterType: "process" } as const;

const sessions: ReturnType<typeof createRunTimeoutExtensionSession>[] = [];
function fixture({ parent = true, maxExtensions = 3 } = {}) {
  const where = vi.fn(async () => parent ? [supervisor] : []);
  const query = { from: () => query, innerJoin: () => query, where };
  const db = { select: () => query } as unknown as Db;
  const appendRunEvent = vi.fn(async () => {});
  const onLog = vi.fn(async () => {});
  const enqueueWakeup = vi.fn(async () => {});
  const publishLiveEvent = vi.fn();
  const session = createRunTimeoutExtensionSession({
    db, run, agent, issueRef,
    adapterConfig: { timeoutExtensionPolicy: {
      leadSec: 5, extensionSec: 10, maxExtensions, activeOutputWindowSec: 10, graceTerminateSec: 2,
    } },
    getProgressSummary: () => ({ lastOutputAtMs: null, excerpt: "Still working" }),
    appendRunEvent, onLog, enqueueWakeup, publishLiveEvent,
  });
  const { deadlineControl } = session;
  const onExpire = vi.fn();
  const controller = createRunDeadlineController({
    ...deadlineControl,
    timeoutSec: 30,
    leadSec: deadlineControl.policy?.leadSec,
    maxExtensions: deadlineControl.policy?.maxExtensions,
    onExpire(snapshot) { onExpire(snapshot); deadlineControl.onExpire?.(snapshot); },
  });
  const detach = deadlineControl.attachController(controller);
  const result = { session, controller, detach, onExpire, appendRunEvent, enqueueWakeup, publishLiveEvent, onLog, where };
  sessions.push(session);
  return result;
}

function pendingCard(input: CreateIssueThreadInteractionInput) {
  return {
    ...input,
    id: "interaction",
    companyId: run.companyId,
    issueId: issueRef.id,
    status: "pending",
    effectiveResolverPolicy: input.addresseeAgentId ? "anyone" : "human_only",
  } as AskUserQuestionsInteraction;
}

async function warn(controller: ReturnType<typeof createRunDeadlineController>) {
  await vi.advanceTimersByTimeAsync(23_000);
  controller.recordActivity();
  await vi.advanceTimersByTimeAsync(2000);
  expect(mocks.create).toHaveBeenCalledOnce();
  return await mocks.create.mock.results[0]!.value as AskUserQuestionsInteraction;
}

function answer(interaction: AskUserQuestionsInteraction, optionId: string) {
  return {
    ...interaction,
    status: "answered" as const,
    result: { version: 1 as const, answers: [{ questionId: "timeout_extension_decision", optionIds: [optionId] }] },
  };
}

describe("live run timeout extension", () => {
  beforeEach(() => {
    vi.useFakeTimers().setSystemTime(1000);
    vi.resetAllMocks();
    mocks.invokable.mockResolvedValue({ invokable: true });
    mocks.create.mockImplementation(async (_issue, input) => pendingCard(input));
    mocks.withdrawInteraction.mockResolvedValue({});
    mocks.activity.mockResolvedValue({});
  });
  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
    vi.useRealTimers();
  });

  it("routes an active run to the eligible parent assignee and wakes the parent issue", async () => {
    const { controller, appendRunEvent, enqueueWakeup, publishLiveEvent } = fixture();
    await warn(controller);
    expect(mocks.create).toHaveBeenCalledWith(
      { id: issueRef.id, companyId: run.companyId },
      expect.objectContaining({
        kind: "ask_user_questions", sourceRunId: run.id, idempotencyKey: "timeout-extension:run:1",
        continuationPolicy: "none", resolverPolicy: "addressee_or_board", addresseeAgentId: supervisor.id,
        summary: expect.stringContaining("Still working"),
      }),
      expect.anything(),
      { supersedePendingSiblingInteractions: false },
    );
    expect(appendRunEvent).toHaveBeenCalledWith(expect.objectContaining({ eventType: "timeout_extension.requested" }));
    expect(publishLiveEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "heartbeat.run.timeout_extension_requested" }));
    expect(enqueueWakeup).toHaveBeenCalledExactlyOnceWith(supervisor.id, expect.objectContaining({
      source: "on_demand", reason: "timeout_extension_approval",
      payload: expect.objectContaining({ issueId: issueRef.id, runId: run.id, interactionId: "interaction" }),
      contextSnapshot: expect.objectContaining({ issueId: supervisor.parentIssueId }),
    }));
  });

  it.each([false, true])("falls back to the board when the parent is unavailable (parent exists: %s)", async (parent) => {
    mocks.invokable.mockResolvedValue({ invokable: false });
    const { controller, enqueueWakeup } = fixture({ parent });
    await warn(controller);
    expect(mocks.create.mock.calls[0]![1]).toMatchObject({ addresseeAgentId: null, resolverPolicy: "board_only" });
    expect(enqueueWakeup).not.toHaveBeenCalled();
  });

  it("records why a silent run went straight to normal timeout", async () => {
    const { appendRunEvent, onExpire, onLog } = fixture();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(appendRunEvent).toHaveBeenCalledWith(expect.objectContaining({ eventType: "timeout_extension.skipped_inactive" }));
    expect(onLog).toHaveBeenCalledWith("stderr", expect.stringContaining("no recent output"));
    expect(onExpire).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ lastExtensionOutcome: null }));
  });

  it.each([
    ["extend_primary", 40], ["extend_double", 50], ["make_unlimited", 0],
  ] as const)("applies %s in-place without a continuation wake", async (option, effectiveTimeoutSec) => {
    const { controller, onExpire, enqueueWakeup, appendRunEvent } = fixture();
    const interaction = await warn(controller);
    expect(await handleTimeoutExtensionInteractionResponse(answer(interaction, option))).toMatchObject({
      effectiveTimeoutSec, unlimited: effectiveTimeoutSec === 0,
    });
    expect(await handleTimeoutExtensionInteractionResponse(answer(interaction, option))).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5100);
    expect(onExpire).not.toHaveBeenCalled();
    expect(enqueueWakeup).toHaveBeenCalledOnce();
    expect(appendRunEvent).toHaveBeenCalledWith(expect.objectContaining({ eventType: "timeout_extension.approved" }));
  });

  it("allows approval during the grace period", async () => {
    const { controller, onExpire, onLog } = fixture();
    const interaction = await warn(controller);
    await vi.advanceTimersByTimeAsync(5500);
    expect(controller.snapshot().lastExtensionOutcome).toBe("timeout_extension_expired");
    expect(onLog).toHaveBeenCalledWith("stderr", expect.stringContaining("Wrap up within 2s"));
    expect(await handleTimeoutExtensionInteractionResponse(answer(interaction, "extend_primary"))).toMatchObject({
      lastExtensionOutcome: "extended",
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it("expires after grace and retires the unanswered interaction", async () => {
    const { controller, onExpire, session, detach } = fixture();
    await warn(controller);
    await vi.advanceTimersByTimeAsync(6999);
    expect(onExpire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onExpire).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ lastExtensionOutcome: "timeout_extension_expired" }));
    expect(mocks.withdrawInteraction).toHaveBeenCalledOnce();
    controller.dispose();
    detach();
    await session.cleanup();
    expect(mocks.withdrawInteraction).toHaveBeenCalledWith(
      expect.anything(), "interaction", { reason: expect.stringContaining("expired") }, expect.anything(),
    );
  });

  it("starts the configured grace period immediately when denied", async () => {
    const { controller, onExpire, publishLiveEvent } = fixture();
    const interaction = await warn(controller);
    await handleTimeoutExtensionInteractionResponse(answer(interaction, "deny_terminate"));
    await vi.advanceTimersByTimeAsync(1999);
    expect(onExpire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onExpire).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ lastExtensionOutcome: "timeout_extension_denied" }));
    expect(publishLiveEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "heartbeat.run.timeout_extension_denied" }));
  });

  it("withdraws a pending card on early completion and clears both live lookups", async () => {
    const { controller, session, detach } = fixture();
    const interaction = await warn(controller);
    controller.dispose();
    detach();
    await session.cleanup();
    expect(mocks.withdrawInteraction).toHaveBeenCalledWith(
      expect.anything(), "interaction", { reason: expect.stringContaining("ended") }, expect.anything(),
    );
    expect(await handleTimeoutExtensionInteractionResponse(answer(interaction, "make_unlimited"))).toBeUndefined();
    await expect(applyRunTimeoutExtensionDecision({ runId: run.id, companyId: run.companyId, decision: "extend" })).rejects.toMatchObject({ status: 409 });
  });

  it("enforces maxExtensions and leaves the final expiry armed", async () => {
    const { controller, onExpire, appendRunEvent } = fixture({ maxExtensions: 1 });
    const interaction = await warn(controller);
    await handleTimeoutExtensionInteractionResponse(answer(interaction, "extend_primary"));
    await expect(applyRunTimeoutExtensionDecision({ runId: run.id, companyId: run.companyId, decision: "extend" })).rejects.toMatchObject({ status: 409 });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(appendRunEvent).toHaveBeenCalledWith(expect.objectContaining({ eventType: "timeout_extension.max_extensions_reached" }));
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it("uses the pending card's resolution path for a direct decision with a custom duration", async () => {
    const { controller, enqueueWakeup } = fixture();
    const interaction = await warn(controller);
    mocks.answerQuestions.mockImplementation(async (_issue, id, input, actor, options) => {
      expect(id).toBe(interaction.id);
      expect(actor).toEqual({ userId: board.actorId });
      const answered = answer(interaction, input.answers[0].optionIds[0]);
      await handleTimeoutExtensionInteractionResponse(answered, options.timeoutExtensionExtraSec);
      return answered;
    });
    await expect(resolveRunTimeoutExtensionDirect({
      runId: run.id, companyId: run.companyId, decision: "extend", extraSec: 7, decidedBy: board,
    })).resolves.toMatchObject({ effectiveTimeoutSec: 37, extensionsGranted: 1 });
    expect(mocks.answerQuestions).toHaveBeenCalledOnce();
    expect(enqueueWakeup).toHaveBeenCalledOnce();
  });

  it("rejects a different company and an unrelated agent before applying a decision", async () => {
    const { controller, where } = fixture();
    await expect(resolveRunTimeoutExtensionDirect({
      runId: run.id, companyId: "other-company", decision: "unlimited", decidedBy: board,
    })).rejects.toMatchObject({ status: 409 });
    where.mockResolvedValueOnce([]);
    await expect(resolveRunTimeoutExtensionDirect({
      runId: run.id, companyId: run.companyId, decision: "unlimited",
      decidedBy: { actorType: "agent", actorId: "unrelated" },
    })).rejects.toMatchObject({ status: 403 });
    expect(controller.snapshot().unlimited).toBe(false);
  });
});


describe("timeout escalation readable output", () => {
  it.each([
    ['{"type":"item.started","item":{"type":"command_execution","command":"curl -sS https://example.com"}}', 'Running command: curl -sS https://example.com'],
    ['78","type":"command_execution","command":"/usr/bin/zsh -lc \'curl -sS', "Running command: /usr/bin/zsh -lc 'curl -sS"],
    ['{"type":"message","text":"Checking progress"}\n{"type":"message","message":"Almost done"}', 'Checking progress\nAlmost done'],
    ['{"type":"command_execution","id":"78', ''],
    ['Still working', 'Still working'],
    ['{"message":"First\\nSecond"}', 'First\nSecond'],
  ])("cleans %s", (raw, expected) => {
    expect(readableTimeoutProgress(raw)).toBe(expected);
  });
});
