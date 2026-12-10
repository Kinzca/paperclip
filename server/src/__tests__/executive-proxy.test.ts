import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@paperclipai/db";
import {
  ISSUE_THREAD_INTERACTION_KINDS, executiveProxyConfigSchema, interactionResolverGovernanceSchema, isExecutiveProxyActive,
  updateCompanySchema,
  resolveExecutiveProxyConfig, type IssueRecoveryAction,
} from "@paperclipai/shared";
import { evaluateIssueThreadInteractionResolverAudience } from "../services/issue-thread-interaction-resolution.js";
import { executiveProxyAttentionForIssues, issueRecoveryActionService, loadExecutiveProxyContext, projectExecutiveProxyAttention } from "../services/issue-recovery-actions.js";
import { logActivity } from "../services/activity-log.js";

const holds = vi.hoisted(() => ({ paused: false }));
vi.mock("../services/issue-tree-control.js", () => ({
  issueTreeControlService: () => ({ getActivePauseHoldGate: async () => holds.paused ? { holdId: "hold" } : null }),
}));
vi.mock("../services/activity-log.js", () => ({ logActivity: vi.fn(), publishActivity: vi.fn() }));

const proxyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const employeeId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const config = { enabled: true, proxyAgentId: proxyId };
const company = { governance: { executiveProxy: config }, status: "active" };
const proxy = { id: proxyId, status: "idle" };
const event = { companyId: "company", issueId: "issue", agentId: employeeId, event: "failed" as const, eventId: "run", cause: "adapter_failed" };
function action(patch: Record<string, unknown> = {}): IssueRecoveryAction {
  return { id: "action", companyId: "company", sourceIssueId: "issue", recoveryIssueId: null,
    kind: "issue_graph_liveness", status: "active", ownerType: "agent", ownerAgentId: proxyId, ownerUserId: null,
    previousOwnerAgentId: null, returnOwnerAgentId: employeeId, cause: "adapter_failed", fingerprint: "incident",
    evidence: { executiveProxy: true, sourceEventId: "first-run", proxyFailedEmployeeRunIds: [] },
    nextAction: "Diagnose", wakePolicy: null, monitorPolicy: null, attemptCount: 0, maxAttempts: 2,
    timeoutAt: new Date(Date.now() + 60_000), lastAttemptAt: new Date(), outcome: null, resolutionNote: null,
    resolvedAt: null, createdAt: new Date(), updatedAt: new Date(), ...patch } as IssueRecoveryAction;
}
/** Each select consumes one result. Writes record their patch and return the supplied row. */
function database(selects: unknown[][], writeRows: unknown[][] = []) {
  const writes: Record<string, unknown>[] = [];
  const query = (rows: unknown[]) => {
    const q: Record<string, unknown> = {};
    for (const name of ["from", "where", "orderBy", "limit", "for", "leftJoin", "innerJoin", "returning"]) q[name] = () => q;
    q.then = (resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(rows).then(resolve, reject);
    return q;
  };
  const db = {
    execute: vi.fn(async () => []), // These lifecycle fixtures have no Chat handoff audience.
    select: vi.fn(() => query(selects.shift() ?? [])),
    update: vi.fn(() => ({ set: (patch: Record<string, unknown>) => { writes.push(patch); return query(writeRows.shift() ?? []); } })),
    insert: vi.fn(() => ({ values: (patch: Record<string, unknown>) => { writes.push(patch); return query(writeRows.shift() ?? []); } })),
    transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  return { db: db as unknown as Db, writes, insert: db.insert, update: db.update };
}

beforeEach(() => { holds.paused = false; vi.clearAllMocks(); });

describe("executive proxy shared contract", () => {
  it.each(ISSUE_THREAD_INTERACTION_KINDS)("accepts %s governance alongside executiveProxy", kind => {
    for (const policy of ["human_only", "not_creator"] as const) {
      const governance = {
        executiveProxy: config,
        [kind]: { defaultPolicy: policy, cap: policy },
      };
      expect(interactionResolverGovernanceSchema.parse(governance)).toEqual(governance);
      expect(updateCompanySchema.parse({ interactionResolverGovernance: governance }))
        .toEqual({ interactionResolverGovernance: governance });
    }
  });

  it("preserves the disabled governance wire shape and resolves safe defaults", () => {
    expect(interactionResolverGovernanceSchema.parse({})).toEqual({});
    expect(resolveExecutiveProxyConfig()).toEqual({ enabled: false, proxyAgentId: null, maxProxyAttempts: 2,
      autoHandleFailures: true, autoHandleBlocked: true, autoRouteL1Interactions: true, filterNonTopLevelUpdates: true, autoArchiveStaleBlockedRoutines: true });
    expect(executiveProxyConfigSchema.parse({})).toEqual({});
  });
  it.each([0, 6, 1.5, -1, NaN])("rejects invalid attempt budget %s", maxProxyAttempts => {
    expect(executiveProxyConfigSchema.safeParse({ maxProxyAttempts }).success).toBe(false);
  });
  it.each([1, 2, 5])("accepts budget %s", maxProxyAttempts => {
    expect(resolveExecutiveProxyConfig({ executiveProxy: executiveProxyConfigSchema.parse({ maxProxyAttempts }) }).maxProxyAttempts).toBe(maxProxyAttempts);
  });
  it("preserves all explicit false flags", () => {
    const flags = { enabled: false, autoHandleFailures: false, autoHandleBlocked: false,
      autoRouteL1Interactions: false, filterNonTopLevelUpdates: false };
    expect(resolveExecutiveProxyConfig({ executiveProxy: flags })).toMatchObject(flags);
  });
  it("rejects invalid agent identities and unknown keys", () => {
    expect(executiveProxyConfigSchema.safeParse({ proxyAgentId: "bad" }).success).toBe(false);
    expect(executiveProxyConfigSchema.safeParse({ bypassApproval: true }).success).toBe(false);
  });
  it.each(["paused", "terminated", "pending_approval"])("fails closed for %s proxy", status => {
    expect(isExecutiveProxyActive({ executiveProxy: config }, { id: proxyId, status })).toBe(false);
  });
  it("requires an enabled config and the matching live proxy", () => {
    expect(isExecutiveProxyActive({ executiveProxy: config }, proxy)).toBe(true);
    expect(isExecutiveProxyActive({}, proxy)).toBe(false);
    expect(isExecutiveProxyActive({ executiveProxy: config }, null)).toBe(false);
    expect(isExecutiveProxyActive({ executiveProxy: config }, { ...proxy, id: employeeId })).toBe(false);
  });
});

describe("executive proxy attention", () => {
  const input = { enabled: true, active: true, proxyAgentId: proxyId };
  it("omits disabled projections", () => expect(projectExecutiveProxyAttention({ ...input, enabled: false })).toBeNull());
  it("projects the active diagnosis and its separate budget", () => {
    expect(projectExecutiveProxyAttention({ ...input, action: action() })).toMatchObject({
      handlingState: "proxy_handling", decisionTier: "L1", handlingAgentId: proxyId,
      proxyAttemptCount: 0, proxyMaxAttempts: 2, recoveryActionId: "action" });
  });
  it.each([{ active: false }, { stopped: true }, { humanOnly: true }])("retains board attention for %j", patch => {
    expect(projectExecutiveProxyAttention({ ...input, action: action(), ...patch })).toMatchObject({ handlingState: "direct_board", handlingAgentId: null });
  });
  it("gives L2 precedence over escalated or active recovery", () => {
    expect(projectExecutiveProxyAttention({ ...input, action: action({ status: "escalated" }), humanOnly: true }))
      .toMatchObject({ handlingState: "direct_board", decisionTier: "L2" });
  });
  it("projects expired diagnoses as escalated", () => {
    expect(projectExecutiveProxyAttention({ ...input, action: action({ timeoutAt: new Date(0) }) }))
      .toMatchObject({ handlingState: "escalated_to_board", decisionTier: "L2", escalationReason: "Proxy diagnosis timed out" });
  });
  it("preserves explicit escalation reasons", () => {
    expect(projectExecutiveProxyAttention({ ...input, action: action({ status: "escalated", ownerAgentId: null,
      evidence: { executiveProxy: true, escalationReason: "Need board credentials" } }) }))
      .toMatchObject({ handlingState: "escalated_to_board", escalationReason: "Need board credentials" });
  });
  it("never hides infrastructure cleanup behind proxy attention", () => {
    expect(projectExecutiveProxyAttention({ ...input, action: action({ evidence: { cleanupAttemptCount: 4 } }) }))
      .toMatchObject({ handlingState: "direct_board", recoveryActionId: null });
  });
});

describe("executive proxy recovery lifecycle", () => {
  it("leaves disabled company behavior untouched", async () => {
    const f = database([[{ governance: {}, status: "active" }]]); const wake = vi.fn();
    await issueRecoveryActionService(f.db).handleProxyEvent(event, wake);
    expect(f.update).not.toHaveBeenCalled(); expect(f.insert).not.toHaveBeenCalled(); expect(wake).not.toHaveBeenCalled();
  });
  it("fails closed when the configured proxy was deleted", async () => {
    const f = database([[company], []]);
    expect((await loadExecutiveProxyContext(f.db, "company")).active).toBe(false);
  });
  it.each(["failed", "timed_out", "blocked"] as const)("routes %s to a separate diagnosis budget", async eventKind => {
    const created = action();
    const f = database([[company], [proxy], [], [{ status: "blocked" }], [], []], [[created]]); const wake = vi.fn();
    const result = await issueRecoveryActionService(f.db).handleProxyEvent({ ...event, event: eventKind }, wake);
    expect(result?.ownerAgentId).toBe(proxyId);
    expect(f.writes[0]).toMatchObject({ ownerAgentId: proxyId, maxAttempts: 2, attemptCount: 0,
      evidence: { executiveProxy: true, retryDomain: "executive_proxy_diagnosis" } });
    expect(wake).toHaveBeenCalledWith(proxyId, expect.objectContaining({ reason: "executive_proxy_recovery" }));
  });
  it.each(["autoHandleFailures", "autoHandleBlocked"])("honors %s=false", async flag => {
    const f = database([[{ ...company, governance: { executiveProxy: { ...config, [flag]: false } } }], [proxy], [], [{ status: "blocked" }], []]);
    const wake = vi.fn();
    await issueRecoveryActionService(f.db).handleProxyEvent({ ...event, event: flag === "autoHandleBlocked" ? "blocked" : "failed" }, wake);
    expect(f.insert).not.toHaveBeenCalled(); expect(wake).not.toHaveBeenCalled();
  });
  it("never routes the proxy's own failure back to itself", async () => {
    const f = database([[company], [proxy], [], [{ status: "blocked" }], []]); const wake = vi.fn();
    await issueRecoveryActionService(f.db).handleProxyEvent({ ...event, agentId: proxyId }, wake);
    expect(wake).not.toHaveBeenCalled(); expect(f.insert).not.toHaveBeenCalled();
  });
  it("preserves manual task pauses", async () => {
    holds.paused = true;
    const f = database([[company], [proxy], [], [{ status: "blocked" }]]); const wake = vi.fn();
    await issueRecoveryActionService(f.db).handleProxyEvent(event, wake);
    expect(wake).not.toHaveBeenCalled(); expect(f.insert).not.toHaveBeenCalled();
  });
  it("preserves workflow pauses", async () => {
    const f = database([[company], [proxy], [], [{ status: "blocked" }], [{ id: "paused-workflow" }]]); const wake = vi.fn();
    await issueRecoveryActionService(f.db).handleProxyEvent(event, wake);
    expect(wake).not.toHaveBeenCalled();
  });
  it("does not overwrite an infrastructure cleanup action", async () => {
    const f = database([[company], [proxy], [action({ evidence: { cleanupAttemptCount: 3 } })], [{ status: "blocked" }], []]);
    const wake = vi.fn(); await issueRecoveryActionService(f.db).handleProxyEvent(event, wake);
    expect(f.update).not.toHaveBeenCalled(); expect(wake).not.toHaveBeenCalled();
  });
  it("deduplicates failed employee runs after diagnosis", async () => {
    const f = database([[company], [proxy], [action({ evidence: { executiveProxy: true, proxyFailedEmployeeRunIds: [event.eventId] } })], [{ status: "blocked" }], []]);
    const wake = vi.fn(); await issueRecoveryActionService(f.db).handleProxyEvent(event, wake);
    expect(f.update).not.toHaveBeenCalled(); expect(wake).not.toHaveBeenCalled();
  });
  it("retries diagnosis after one failed employee continuation", async () => {
    const f = database([[company], [proxy], [action()], [{ status: "blocked" }], []], [[action({ attemptCount: 1 })]]);
    const wake = vi.fn(); await issueRecoveryActionService(f.db).handleProxyEvent(event, wake);
    expect(wake).toHaveBeenCalledWith(proxyId, expect.objectContaining({ idempotencyKey: "executive-proxy:action:1" }));
  });
  it("escalates atomically at the cap and clears automatic wake paths", async () => {
    const f = database([[company], [proxy], [action({ attemptCount: 1 })], [{ status: "blocked" }], [], [action({ attemptCount: 2 })]],
      [[action({ attemptCount: 2 })], [action({ status: "escalated", ownerAgentId: null })]]);
    const wake = vi.fn(); await issueRecoveryActionService(f.db).handleProxyEvent(event, wake);
    expect(f.writes[1]).toMatchObject({ status: "escalated", ownerType: "board", ownerAgentId: null,
      wakePolicy: null, monitorPolicy: null, evidence: { escalationReason: "Proxy attempt budget exhausted" } });
    expect(wake).not.toHaveBeenCalled(); expect(logActivity).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "issue.proxy_escalated" }), expect.any(Array));
  });
  it.each(["succeeded", "closed"] as const)("closes the recovery after %s", async kind => {
    const f = database([[company], [proxy], [action()]], [[action({ status: "resolved" })]]); const wake = vi.fn();
    const result = await issueRecoveryActionService(f.db).handleProxyEvent({ ...event, event: kind }, wake);
    expect(result?.status).toBe("resolved"); expect(wake).not.toHaveBeenCalled();
  });
  it("does not close blocked recovery when the employee exits successfully", async () => {
    const f = database([[company], [proxy], [action({ cause: "blocked" })], [{ status: "blocked" }]]);
    const result = await issueRecoveryActionService(f.db).handleProxyEvent({ ...event, event: "succeeded" }, vi.fn());
    expect(result?.status).toBe("active");
    expect(f.update).not.toHaveBeenCalled();
  });
  it("does not close employee recovery merely because the proxy finished running", async () => {
    const f = database([[company], [proxy], [action()]]);
    await issueRecoveryActionService(f.db).handleProxyEvent({ ...event, event: "succeeded", agentId: proxyId }, vi.fn());
    expect(f.update).not.toHaveBeenCalled();
  });
  it("rejects an unrelated agent's active escalation", async () => {
    const f = database([[action()]]);
    await expect(issueRecoveryActionService(f.db).escalateProxy("company", "issue", "Need board", { agentId: employeeId }, "action"))
      .rejects.toMatchObject({ status: 403 });
  });
  it("lets the handling proxy explicitly escalate with an audit reason", async () => {
    const f = database([[action()]], [[action({ status: "escalated" })]]);
    await issueRecoveryActionService(f.db).escalateProxy("company", "issue", "Need board credentials", { agentId: proxyId }, "action");
    expect(f.writes[0]).toMatchObject({ status: "escalated", evidence: { escalationReason: "Need board credentials" } });
  });
});

describe("executive proxy cannot cross resolver boundaries", () => {
  it.each(["human_only", "board_only"])("denies the proxy under %s", policy => {
    expect(evaluateIssueThreadInteractionResolverAudience({ actor: { type: "agent", agentId: proxyId, runId: "run" },
      interaction: { effectiveResolverPolicy: policy, createdByAgentId: employeeId } })).toMatchObject({ allowed: false, status: 403 });
  });
  it("denies governed actions even with an addressed proxy", () => {
    expect(evaluateIssueThreadInteractionResolverAudience({ actor: { type: "agent", agentId: proxyId, runId: "run" },
      interaction: { effectiveResolverPolicy: "anyone", addresseeAgentId: proxyId }, governedAction: true }))
      .toMatchObject({ allowed: false, status: 403 });
  });
  it("preserves not_creator and run attribution", () => {
    expect(evaluateIssueThreadInteractionResolverAudience({ actor: { type: "agent", agentId: proxyId, runId: "run" },
      interaction: { effectiveResolverPolicy: "not_creator", createdByAgentId: proxyId } })).toMatchObject({ allowed: false, status: 403 });
    expect(evaluateIssueThreadInteractionResolverAudience({ actor: { type: "agent", agentId: proxyId, runId: null },
      interaction: { effectiveResolverPolicy: "anyone", addresseeAgentId: proxyId } })).toMatchObject({ allowed: false });
  });
  it("allows an attributed proxy to answer an employee's L1 question", () => {
    expect(evaluateIssueThreadInteractionResolverAudience({ actor: { type: "agent", agentId: proxyId, runId: "proxy-run" },
      interaction: { effectiveResolverPolicy: "not_creator", createdByAgentId: employeeId, addresseeAgentId: proxyId } })).toMatchObject({ allowed: true });
  });
});


describe("executive proxy inbox projection consistency", () => {
  it.each([
    { pending: [], approvals: [], workflows: [], state: "proxy_handling", tier: "L1" },
    { pending: [{ issueId: "issue", policy: "human_only" }], approvals: [], workflows: [], state: "direct_board", tier: "L2" },
    { pending: [{ issueId: "issue", policy: "anyone", kind: "request_confirmation", payload: { toolAction: {} } }], approvals: [], workflows: [], state: "direct_board", tier: "L2" },
    { pending: [], approvals: [{ issueId: "issue" }], workflows: [], state: "direct_board", tier: "L2" },
    { pending: [], approvals: [], workflows: [{ nodes: { approval: { issueId: "issue", status: "running" } }, snapshot: { definition: { nodes: [{ id: "approval", kind: "approval" }] } } }], state: "direct_board", tier: "L2" },
  ])("projects $state/$tier with existing board boundaries", async row => {
    const f = database([[company], [proxy], [action()], row.pending, [{ id: "issue", status: "blocked" }], row.approvals, row.workflows, []]);
    const projection = (await executiveProxyAttentionForIssues(f.db, "company", ["issue"])).get("issue");
    expect(projection).toMatchObject({ handlingState: row.state, decisionTier: row.tier, recoveryActionId: "action" });
  });
  it("escalates failed delivery instead of leaving a hidden action", async () => {
    const f = database([[company], [proxy], [], [{ status: "blocked" }], [], [], [action()]],
      [[action()], [action({ status: "escalated", ownerAgentId: null })]]);
    const result = await issueRecoveryActionService(f.db).handleProxyEvent(event, vi.fn().mockRejectedValue(new Error("Agent paused")));
    expect(result?.status).toBe("escalated");
    expect(f.writes.at(-1)).toMatchObject({ ownerType: "board", evidence: { escalationReason: "Proxy diagnosis delivery failed; board intervention required" } });
  });
  it("escalates expired diagnosis without another wake", async () => {
    const expired = action({ timeoutAt: new Date(0) });
    const f = database([[company], [proxy], [expired], [{ status: "blocked" }], [], [expired]], [[action({ status: "escalated" })]]);
    const wake = vi.fn(); await issueRecoveryActionService(f.db).handleProxyEvent(event, wake);
    expect(f.writes[0]).toMatchObject({ status: "escalated", evidence: { escalationReason: "Proxy diagnosis timed out" } });
    expect(wake).not.toHaveBeenCalled();
  });
  it("escalates a failed proxy diagnosis without self-retry", async () => {
    const f = database([[company], [proxy], [action()], [{ status: "blocked" }], [], [action()]], [[action({ status: "escalated" })]]);
    const wake = vi.fn(); await issueRecoveryActionService(f.db).handleProxyEvent({ ...event, agentId: proxyId }, wake);
    expect(f.writes[0]).toMatchObject({ status: "escalated", ownerType: "board" }); expect(wake).not.toHaveBeenCalled();
  });
});


describe("executive proxy timeout scheduler", () => {
  it("uses the existing scheduler to persist board escalation after the deadline", async () => {
    const f = database([[{ companyId: "company", issueId: "issue", actionId: "action" }], [action()]],
      [[action({ status: "escalated" })]]);
    expect(await issueRecoveryActionService(f.db).sweepExecutiveProxyTimeouts(new Date())).toBe(1);
    expect(f.writes[0]).toMatchObject({ status: "escalated", ownerType: "board", evidence: { escalationReason: "Proxy diagnosis timed out" } });
  });
});


describe("executive proxy stale event fencing", () => {
  it("does not let an older success close a newer incident", async () => {
    const f = database([[company], [proxy], [action()]]);
    await issueRecoveryActionService(f.db).handleProxyEvent({ ...event, event: "succeeded", occurredAt: new Date(0) }, vi.fn());
    expect(f.update).not.toHaveBeenCalled();
  });
});
