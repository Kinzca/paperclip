import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { agents, companies, heartbeatRuns, issues, issueRecoveryActions, issueQuestionResponseDeliveries, createDb, type Db } from "@paperclipai/db";
import { startEmbeddedPostgresTestDatabase, getEmbeddedPostgresTestSupport } from "./helpers/embedded-postgres.js";
import { companyService } from "../services/companies.js";
import { issueThreadInteractionService } from "../services/issue-thread-interactions.js";
import { issueRecoveryActionService, executiveProxyAttentionForIssues } from "../services/issue-recovery-actions.js";

const support = await getEmbeddedPostgresTestSupport();
const postgres = support.supported ? describe : describe.skip;
postgres("executive proxy PostgreSQL contract", () => {
  let db: Db;
  let temporary: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | undefined;
  let sandboxBlocked = false;
  beforeAll(async () => {
    try {
      temporary = await startEmbeddedPostgresTestDatabase("paperclip-executive-proxy-");
      db = createDb(temporary.connectionString);
    } catch (error) {
      if (/EPERM|operation not permitted/.test(String(error))) sandboxBlocked = true;
      else throw error;
    }
  });
  beforeEach(({ skip }) => { if (sandboxBlocked) skip(); });
  afterAll(async () => { await temporary?.cleanup(); });

  async function fixture(enabled = true) {
    const companyId = randomUUID(), proxyId = randomUUID(), employeeId = randomUUID(), issueId = randomUUID(), runId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Proxy contract", issuePrefix: `P${companyId.slice(0, 6)}`,
      requireBoardApprovalForNewAgents: false, interactionResolverGovernance: { executiveProxy: { enabled, proxyAgentId: proxyId } } });
    await db.insert(agents).values([
      { id: proxyId, companyId, name: "Proxy", role: "ceo", status: "active", adapterType: "process" },
      { id: employeeId, companyId, name: "Employee", role: "engineer", status: "active", adapterType: "process" },
    ]);
    await db.insert(issues).values({ id: issueId, companyId, title: "Employee task", status: "in_progress", assigneeAgentId: employeeId });
    await db.insert(heartbeatRuns).values({ id: runId, companyId, agentId: employeeId, invocationSource: "manual",
      status: "running", contextSnapshot: { issueId }, startedAt: new Date() });
    return { companyId, proxyId, employeeId, issueId, runId };
  }
  function question(runId: string) {
    return { kind: "ask_user_questions" as const, sourceRunId: runId, continuationPolicy: "wake_assignee" as const,
      payload: { version: 1 as const, questions: [{ id: "scope", prompt: "Which scope?", selectionMode: "single" as const,
        options: [{ id: "phase-1", label: "Phase 1" }] }] } };
  }
  it.each(["missing", "other_company", "terminated", "pending_approval"])("rejects %s proxy config with 400", async kind => {
    const f = await fixture(); let proxyId = randomUUID();
    if (kind === "other_company") proxyId = (await fixture()).proxyId;
    if (kind === "terminated" || kind === "pending_approval") {
      proxyId = f.proxyId;
      await db.update(agents).set({ status: kind }).where(eq(agents.id, proxyId));
    }
    await expect(companyService(db).update(f.companyId, { interactionResolverGovernance: { executiveProxy: { enabled: true,
      ...(kind !== "missing" ? { proxyAgentId: proxyId } : {}) } } })).rejects.toMatchObject({ status: 400 });
  });
  it("keeps blocked recovery active when the employee process succeeds, then resolves after progress", async () => {
    const f = await fixture();
    const service = issueRecoveryActionService(db);
    const wake = vi.fn();
    await db.update(issues).set({ status: "blocked" }).where(eq(issues.id, f.issueId));
    const action = await service.handleProxyEvent({ companyId: f.companyId, issueId: f.issueId,
      agentId: f.employeeId, event: "blocked", eventId: "blocked-event" }, wake);
    expect(action?.status).toBe("active");
    await service.handleProxyEvent({ companyId: f.companyId, issueId: f.issueId,
      agentId: f.employeeId, event: "succeeded", eventId: f.runId }, wake);
    expect((await service.getActiveForIssue(f.companyId, f.issueId))?.id).toBe(action?.id);
    await db.update(issues).set({ status: "in_progress" }).where(eq(issues.id, f.issueId));
    await service.handleProxyEvent({ companyId: f.companyId, issueId: f.issueId,
      agentId: f.employeeId, event: "succeeded", eventId: f.runId }, wake);
    expect(await service.getActiveForIssue(f.companyId, f.issueId)).toBeNull();
  });
  it("routes L1 employee questions and preserves idempotency", async () => {
    const f = await fixture(); const service = issueThreadInteractionService(db);
    const input = { ...question(f.runId), idempotencyKey: "same-question" };
    const first = await service.create({ id: f.issueId, companyId: f.companyId }, input, { agentId: f.employeeId, runId: f.runId });
    const again = await service.create({ id: f.issueId, companyId: f.companyId }, input, { agentId: f.employeeId, runId: f.runId });
    expect(first.addresseeAgentId).toBe(f.proxyId); expect(again.id).toBe(first.id);
    expect((await executiveProxyAttentionForIssues(db, f.companyId, [f.issueId])).get(f.issueId)).toMatchObject({ handlingState: "proxy_handling" });
  });
  it("preserves disabled routing", async () => {
    const f = await fixture(false);
    const card = await issueThreadInteractionService(db).create({ id: f.issueId, companyId: f.companyId }, question(f.runId), { agentId: f.employeeId, runId: f.runId });
    expect(card.addresseeAgentId).toBeNull(); expect((await executiveProxyAttentionForIssues(db, f.companyId, [f.issueId])).size).toBe(0);
  });
  it("never routes human-only questions", async () => {
    const f = await fixture();
    const card = await issueThreadInteractionService(db).create({ id: f.issueId, companyId: f.companyId },
      { ...question(f.runId), resolverPolicy: "human_only" }, { agentId: f.employeeId, runId: f.runId });
    expect(card.addresseeAgentId).toBeNull();
    expect((await executiveProxyAttentionForIssues(db, f.companyId, [f.issueId])).get(f.issueId)).toMatchObject({ handlingState: "direct_board", decisionTier: "L2" });
  });
  it("fails closed when the routed proxy is subsequently paused", async () => {
    const f = await fixture(); const service = issueRecoveryActionService(db); const wake = vi.fn();
    await service.handleProxyEvent({ companyId: f.companyId, issueId: f.issueId, agentId: f.employeeId, event: "failed", eventId: f.runId }, wake);
    await db.update(agents).set({ status: "paused" }).where(eq(agents.id, f.proxyId));
    expect((await executiveProxyAttentionForIssues(db, f.companyId, [f.issueId])).get(f.issueId)).toMatchObject({ handlingState: "escalated_to_board" });
    const [action] = await db.select().from(issueRecoveryActions).where(eq(issueRecoveryActions.sourceIssueId, f.issueId));
    expect(action.ownerType).toBe("board"); expect(action.evidence.escalationReason).toBe("Proxy agent unavailable");
  });
  it("attributes proxy answers and durably resumes the original employee", async () => {
    const f = await fixture(); const service = issueThreadInteractionService(db);
    const card = await service.create({ id: f.issueId, companyId: f.companyId }, question(f.runId), { agentId: f.employeeId, runId: f.runId });
    const proxyRunId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: proxyRunId, companyId: f.companyId, agentId: f.proxyId,
      invocationSource: "manual", status: "running", contextSnapshot: { issueId: f.issueId }, startedAt: new Date() });
    const answered = await service.answerQuestions({ id: f.issueId, companyId: f.companyId, status: "in_progress" }, card.id,
      { answers: [{ questionId: "scope", optionIds: ["phase-1"] }] }, { agentId: f.proxyId, runId: proxyRunId });
    expect(answered).toMatchObject({ status: "answered", resolvedByAgentId: f.proxyId, resolvedByRunId: proxyRunId });
    const delivery = await db.select().from(issueQuestionResponseDeliveries).where(eq(issueQuestionResponseDeliveries.interactionId, card.id));
    expect(delivery).toHaveLength(1); expect(delivery[0].sourceRunId).toBe(f.runId);
  });
  it("preserves explicit recipients and the L1 routing opt-out", async () => {
    const f = await fixture(); const otherId = randomUUID();
    await db.insert(agents).values({ id: otherId, companyId: f.companyId, name: "Other", role: "engineer", status: "active", adapterType: "process" });
    const service = issueThreadInteractionService(db);
    const explicit = await service.create({ id: f.issueId, companyId: f.companyId }, { ...question(f.runId), addresseeAgentId: otherId }, { agentId: f.employeeId, runId: f.runId });
    expect(explicit.addresseeAgentId).toBe(otherId);
    await db.update(companies).set({ interactionResolverGovernance: { executiveProxy: { enabled: true,
      proxyAgentId: f.proxyId, autoRouteL1Interactions: false } } }).where(eq(companies.id, f.companyId));
    const unrouted = await service.create({ id: f.issueId, companyId: f.companyId }, question(f.runId), { agentId: f.employeeId, runId: f.runId });
    expect(unrouted.addresseeAgentId).toBeNull();
  });
  it("counts concurrent failed continuations once per event and never above the cap", async () => {
    const f = await fixture(); const wake = vi.fn(); const service = issueRecoveryActionService(db);
    const event = { companyId: f.companyId, issueId: f.issueId, agentId: f.employeeId, event: "failed" as const, eventId: f.runId };
    await service.handleProxyEvent(event, wake);
    await Promise.all(Array.from({ length: 4 }, () => issueRecoveryActionService(db).handleProxyEvent({ ...event, eventId: "retry-1" }, wake)));
    expect((await service.getActiveForIssue(f.companyId, f.issueId))?.attemptCount).toBe(1);
    await service.handleProxyEvent({ ...event, eventId: "retry-2" }, wake);
    expect(await service.getActiveForIssue(f.companyId, f.issueId)).toMatchObject({ attemptCount: 2, status: "escalated", ownerType: "board" });
  });
});
