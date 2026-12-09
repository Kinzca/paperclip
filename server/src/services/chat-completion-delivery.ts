import type { ChatHandoffTaskSummary } from "@paperclipai/shared";
import { executiveProxyAttentionForIssues } from "./issue-recovery-actions.js";
import { notifyDeliveryWork, DELIVERY_QUEUES } from "./delivery-work-notifications.js";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { agents, agentWakeupRequests, chatCompletionDeliveries as deliveries, chatTaskHandoffs as handoffs,
  heartbeatRuns, issueComments, issues, type Db } from "@paperclipai/db";
import { instanceSettingsService } from "./instance-settings.js";

export const CHAT_COMPLETION_WAKE_REASON = "chat_task_completed";
const MAX_ATTEMPTS = 5;
const LEASE_MS = 60_000;
type Issue = typeof issues.$inferSelect;
type Run = typeof heartbeatRuns.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Connection = Db | Tx;
const pending = ["pending", "queued"] as const;
const activeRuns = ["queued", "scheduled_retry", "running"];
function ids(run: Run): string[] {
  const value = run.contextSnapshot?.chatCompletionDeliveryIds;
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export async function recordChatHandoff(tx: Connection, task: Issue, actorRunId: string | null | undefined) {
  if (!actorRunId || task.conversationAgentId || !task.createdByAgentId) return;
  const [run] = await tx.select().from(heartbeatRuns).where(and(eq(heartbeatRuns.id, actorRunId),
    eq(heartbeatRuns.companyId, task.companyId), eq(heartbeatRuns.agentId, task.createdByAgentId)));
  const sourceId = run?.nativeIssueId ?? run?.contextSnapshot?.issueId;
  if (typeof sourceId !== "string" || sourceId === task.id) return;
  const [source] = await tx.select().from(issues).where(and(eq(issues.id, sourceId), eq(issues.companyId, task.companyId)));
  if (!source?.conversationAgentId || source.conversationAgentId !== run.agentId ||
    source.conversationSessionGeneration !== run.contextSnapshot?.conversationSessionGeneration) return;
  await tx.insert(handoffs).values({ taskId: task.id, companyId: task.companyId,
    conversationId: source.id, agentId: source.conversationAgentId, sessionGeneration: source.conversationSessionGeneration }).onConflictDoNothing();
}

/** Must run on the same transaction as status projection (including native arbitration). */
export async function recordChatCompletion(tx: Connection, before: Issue, after: Issue): Promise<boolean> {
  if (before.status === after.status) return false;
  await tx.update(deliveries).set({ status: "superseded" }).where(and(eq(deliveries.taskId, after.id),
    eq(deliveries.companyId, after.companyId), inArray(deliveries.status, [...pending])));
  if (after.status !== "done") return false;
  const [handoff] = await tx.select().from(handoffs).where(and(eq(handoffs.taskId, after.id), eq(handoffs.companyId, after.companyId)));
  if (!handoff) return false;
  await notifyDeliveryWork(tx, DELIVERY_QUEUES.chatCompletion);
  await tx.insert(deliveries).values({ companyId: after.companyId, taskId: after.id, statusVersion: after.statusVersion }).onConflictDoNothing();
  return true;
}

async function loadAudience(tx: Connection, deliveryId: string) {
  const [row] = await tx.select({ delivery: deliveries, handoff: handoffs, task: issues }).from(deliveries)
    .innerJoin(handoffs, and(eq(handoffs.taskId, deliveries.taskId), eq(handoffs.companyId, deliveries.companyId)))
    .innerJoin(issues, and(eq(issues.id, deliveries.taskId), eq(issues.companyId, deliveries.companyId)))
    .where(eq(deliveries.id, deliveryId));
  if (!row) return null;
  const [source] = await tx.select().from(issues).where(and(eq(issues.id, row.handoff.conversationId), eq(issues.companyId, row.handoff.companyId)));
  return { ...row, source };
}
function current(row: NonNullable<Awaited<ReturnType<typeof loadAudience>>>) {
  return row.task.status === "done" && !["superseded", "exhausted"].includes(row.delivery.status) &&
    row.source?.conversationAgentId === row.handoff.agentId &&
    row.source.conversationSessionGeneration === row.handoff.sessionGeneration;
}

async function taskResult(tx: Connection, task: Issue) {
  // Never copy worker-authored titles, comments or document bodies into the
  // source agent's instructions. These links and lifecycle facts are generated
  // by the server; the saved work remains on its normal access-controlled task.
  const [summary] = await tx.execute(sql`select p.name as "projectName",
    case when e.id is not null then e.branch_name else w.repo_ref end as "workspaceBranch",
    case when e.id is not null then e.cwd else w.cwd end as "workspaceCwd",
    (select count(*)::int from issue_documents d where d.company_id = i.company_id and d.issue_id = i.id) as documents,
    (select count(*)::int from issue_attachments a where a.company_id = i.company_id and a.issue_id = i.id) as attachments,
    (select count(*)::int from issue_work_products wp where wp.company_id = i.company_id and wp.issue_id = i.id) as products
    from issues i left join projects p on p.id = i.project_id and p.company_id = i.company_id
    left join execution_workspaces e on e.id = i.execution_workspace_id and e.company_id = i.company_id
    left join project_workspaces w on w.id = i.project_workspace_id and w.company_id = i.company_id
    where i.id = ${task.id} and i.company_id = ${task.companyId}`);
  const counts = { documents: Number(summary?.documents ?? 0), attachments: Number(summary?.attachments ?? 0), workProducts: Number(summary?.products ?? 0) };
  return { id: task.id, identifier: task.identifier, status: task.status,
    completedAt: task.completedAt, url: `/issues/${task.identifier ?? task.id}`,
    projectName: summary?.projectName ?? null, workspaceBranch: summary?.workspaceBranch ?? null,
    workspaceCwd: summary?.workspaceCwd ?? null, executionWorkspaceId: task.executionWorkspaceId,
    deliverableCounts: { ...counts, total: counts.documents + counts.attachments + counts.workProducts },
    hasSavedDocuments: counts.documents > 0 };
}

/** A completed onboarding parent still owes the result of its own child handoff.
 * This permits a reporting turn without reopening Done or reviving cancellation. */
export async function isCompletedOnboardingHandoffWake(db: Connection, input: {
  companyId: string; issueId: string; agentId: string; reason: string | null;
  contextSnapshot: Record<string, unknown>;
}) {
  if (input.reason !== "issue_children_completed" || typeof input.contextSnapshot.completedChildIssueId !== "string") return false;
  const [source] = await db.select().from(issues).where(and(eq(issues.id, input.issueId), eq(issues.companyId, input.companyId)));
  if (source?.originKind !== "onboarding_first_task" || source.status !== "done" || source.assigneeAgentId !== input.agentId) return false;
  const children = await db.select({ id: issues.id, status: issues.status }).from(issues)
    .where(and(eq(issues.companyId, input.companyId), eq(issues.parentId, source.id)));
  return children.some(child => child.id === input.contextSnapshot.completedChildIssueId && child.status === "done") &&
    children.every(child => ["done", "cancelled"].includes(child.status));
}

/** Freeze the input at turn start. New completions cannot be consumed by an already-running turn. */
export async function prepareChatCompletionTurn(db: Db, run: Run): Promise<Run> {
  const issueId = run.contextSnapshot?.issueId;
  if (typeof issueId !== "string") return run;
  return db.transaction(async tx => {
    const [source] = await tx.select().from(issues).where(and(eq(issues.id, issueId), eq(issues.companyId, run.companyId))).for("update");
    if (!source) return run;
    if (source.originKind === "onboarding_first_task" && run.contextSnapshot?.wakeReason === "issue_children_completed") {
      const children = await tx.select().from(issues).where(and(eq(issues.companyId, run.companyId), eq(issues.parentId, source.id), eq(issues.status, "done"))).orderBy(issues.createdAt).limit(20);
      const contextSnapshot = { ...run.contextSnapshot, onboardingCompletion: true,
        chatCompletionUpdates: await Promise.all(children.map(child => taskResult(tx, child))) };
      await tx.update(heartbeatRuns).set({ contextSnapshot }).where(eq(heartbeatRuns.id, run.id));
      return { ...run, contextSnapshot };
    }
    const initialIds = ids(run);
    // Only completion wakes absorb pending events; ordinary user turns retain their existing input.
    if (initialIds.length === 0 && run.contextSnapshot?.wakeReason !== CHAT_COMPLETION_WAKE_REASON) return run;
    if (run.contextSnapshot?.conversationSessionGeneration !== source.conversationSessionGeneration) throw new Error("chat_completion_superseded");
    const rows = await tx.select({ delivery: deliveries }).from(deliveries).innerJoin(handoffs, eq(handoffs.taskId, deliveries.taskId))
      .where(and(eq(deliveries.companyId, run.companyId), eq(handoffs.conversationId, issueId),
        eq(handoffs.agentId, run.agentId), eq(handoffs.sessionGeneration, source.conversationSessionGeneration),
        inArray(deliveries.status, [...pending]),
        sql`(${deliveries.targetRunId} is null or ${deliveries.targetRunId} = ${run.id})`))
      .orderBy(asc(deliveries.createdAt)).limit(20);
    const updates: Awaited<ReturnType<typeof taskResult>>[] = [];
    const accepted: string[] = [];
    for (const { delivery } of rows) {
      const row = await loadAudience(tx, delivery.id);
      if (!row || !current(row)) {
        await tx.update(deliveries).set({ status: "superseded" }).where(eq(deliveries.id, delivery.id));
        continue;
      }
      accepted.push(delivery.id); updates.push(await taskResult(tx, row.task));
      await tx.update(deliveries).set({ status: "queued", targetRunId: run.id }).where(eq(deliveries.id, delivery.id));
    }
    if (accepted.length === 0) throw new Error("chat_completion_superseded");
    const contextSnapshot = { ...run.contextSnapshot, chatCompletionDeliveryIds: accepted, chatCompletionUpdates: updates };
    await tx.update(heartbeatRuns).set({ contextSnapshot }).where(eq(heartbeatRuns.id, run.id));
    return { ...run, contextSnapshot };
  });
}

export function chatCompletionInstruction(context: Record<string, unknown>) {
  if (!Array.isArray(context.chatCompletionUpdates) || !context.chatCompletionUpdates.length) return "";
  return `\n\nDelegated work has completed. Use a concise structured brief: task link, project, Git branch/worktree, deliverable counts and acceptance link to the original task. Tell the user in this conversation what finished and provide access using the supplied task links. Report completion only for the tasks listed in this update; other tasks receive their own completion updates. Use the recorded status and result locations; do not repeat a promise to do work that is already Done. Do not start more work or change these tasks. The following JSON contains server-recorded lifecycle facts and result locations:\n${JSON.stringify(context.chatCompletionUpdates)}`;
}

/** Called under the comment transaction, before insertion. An event can publish only once. */
export async function existingChatCompletionReply(tx: Connection, runId: string, issueId: string) {
  const [run] = await tx.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, runId));
  if (!run || ids(run).length === 0) return null;
  const rows = await tx.select().from(deliveries).where(and(eq(deliveries.companyId, run.companyId), inArray(deliveries.id, ids(run))));
  for (const delivery of rows) {
    // Match the status writer's task-first lock order, then reload the outbox
    // row so a concurrent reopen cannot leave us with its pre-commit snapshot.
    await tx.select({ id: issues.id }).from(issues).where(and(eq(issues.id, delivery.taskId), eq(issues.companyId, run.companyId))).for("update");
    const row = await loadAudience(tx, delivery.id);
    if (!row || row.source?.id !== issueId || row.handoff.agentId !== run.agentId || !current(row)) throw new Error("chat_completion_superseded");
    if (delivery.responseCommentId) {
      const [comment] = await tx.select().from(issueComments).where(and(eq(issueComments.id, delivery.responseCommentId), eq(issueComments.issueId, issueId)));
      if (comment) return comment;
    }
    if (delivery.status !== "queued" || delivery.targetRunId !== runId) throw new Error("chat_completion_superseded");
  }
  if (rows.length !== ids(run).length) throw new Error("chat_completion_superseded");
  return null;
}
export async function acknowledgeChatCompletionReply(tx: Connection, runId: string, commentId: string) {
  await tx.update(deliveries).set({ status: "delivered", responseCommentId: commentId, error: null })
    .where(and(eq(deliveries.targetRunId, runId), eq(deliveries.status, "queued")));
}

export function chatCompletionDeliveryService(db: Db, heartbeat: { wakeup(agentId: string, options: {
  source: "automation"; triggerDetail: "system"; reason: string; idempotencyKey: string; allowRunCoalescing: boolean;
  requestedByActorType: "system"; requestedByActorId: string; payload: Record<string, unknown>; contextSnapshot: Record<string, unknown>;
}): Promise<{ id: string } | null> }) {
  async function deliver(id: string): Promise<void> {
    // Lease outbox work before leaving the transaction; recovery reuses the same wake key.
    const claimed = await db.update(deliveries).set({ nextAttemptAt: new Date(Date.now() + LEASE_MS) })
      .where(and(eq(deliveries.id, id), inArray(deliveries.status, [...pending]), lte(deliveries.nextAttemptAt, new Date())))
      .returning().then(rows => rows[0]);
    if (!claimed) return;
    try {
      const row = await loadAudience(db, id);
      if (!row || !current(row)) {
        await db.update(deliveries).set({ status: "superseded" }).where(eq(deliveries.id, id)); return;
      }
      if (!(await instanceSettingsService(db).getExperimental()).enableAgentChat) return;
      const [agent] = await db.select().from(agents).where(and(eq(agents.id, row.handoff.agentId), eq(agents.companyId, claimed.companyId)));
      if (!agent || ["paused", "terminated"].includes(agent.status)) return;
      const key = `chat-completion:${id}:${claimed.attempts}`;
      const wakes = await db.select().from(agentWakeupRequests).where(and(eq(agentWakeupRequests.companyId, claimed.companyId), eq(agentWakeupRequests.idempotencyKey, key)));
      const runId = claimed.targetRunId ?? wakes.find(w => w.runId)?.runId;
      if (runId) {
        const [run] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, runId));
        if (run && activeRuns.includes(run.status)) return;
        // A published reply is acknowledged in its own transaction, independent of run outcome.
        const [latest] = await db.select().from(deliveries).where(eq(deliveries.id, id));
        if (!latest || !pending.includes(latest.status as typeof pending[number])) return;
        await db.update(deliveries).set({ status: claimed.attempts + 1 >= MAX_ATTEMPTS ? "exhausted" : "pending",
          attempts: claimed.attempts + 1, targetRunId: null, nextAttemptAt: new Date(),
          error: run?.error ?? "Completion turn ended without a reply" })
          .where(and(eq(deliveries.id, id), inArray(deliveries.status, [...pending])));
        // The failed run is already terminal. Reclaim the advanced attempt now;
        // a second lease interval would only delay restart recovery. The atomic
        // claim and fresh wake key still serialize competing sweepers.
        if (claimed.attempts + 1 < MAX_ATTEMPTS) await deliver(id);
        return;
      }
      if (wakes.some(w => ["queued", "claimed", "deferred_issue_execution", "coalesced"].includes(w.status))) return;
      if (wakes.length) {
        // Terminal receipts must advance the key; reusing them collides forever.
        const dailyCap = wakes.some(w => w.reason?.startsWith("heartbeat.daily_"));
        const next = new Date(Date.now() + LEASE_MS);
        if (dailyCap) next.setUTCHours(24, 0, 0, 0);
        await db.update(deliveries).set({ attempts: claimed.attempts + 1, targetRunId: null,
          status: !dailyCap && claimed.attempts + 1 >= MAX_ATTEMPTS ? "exhausted" : "pending",
          nextAttemptAt: next, error: wakes[0].reason ?? "Completion wake did not start" })
          .where(and(eq(deliveries.id, id), inArray(deliveries.status, [...pending])));
        return;
      }
      // One undispatched head per conversation. Its turn absorbs the remaining
      // events at admission; events arriving after admission need a later turn.
      const siblings = await db.select({ delivery: deliveries, run: heartbeatRuns }).from(deliveries)
        .innerJoin(handoffs, eq(handoffs.taskId, deliveries.taskId))
        .leftJoin(heartbeatRuns, eq(heartbeatRuns.id, deliveries.targetRunId))
        .where(and(eq(deliveries.companyId, claimed.companyId), eq(handoffs.conversationId, row.handoff.conversationId),
          eq(handoffs.sessionGeneration, row.handoff.sessionGeneration), inArray(deliveries.status, [...pending])))
        .orderBy(asc(deliveries.createdAt), asc(deliveries.id));
      if (siblings.some(s => s.run && activeRuns.includes(s.run.status) &&
        !Array.isArray(s.run.contextSnapshot?.chatCompletionUpdates))) return;
      if (siblings.find(s => !s.delivery.targetRunId)?.delivery.id !== id) return;
      const run = await heartbeat.wakeup(row.handoff.agentId, {
        source: "automation", triggerDetail: "system", reason: CHAT_COMPLETION_WAKE_REASON, idempotencyKey: key, allowRunCoalescing: false,
        requestedByActorType: "system", requestedByActorId: "chat_completion_delivery",
        payload: { issueId: row.handoff.conversationId, chatCompletionDeliveryIds: [id] },
        contextSnapshot: { issueId: row.handoff.conversationId, taskId: row.handoff.conversationId,
          wakeReason: CHAT_COMPLETION_WAKE_REASON, chatCompletionDeliveryIds: [id], conversationSessionGeneration: row.handoff.sessionGeneration },
      });
      if (!run) {
        const receipts = await db.select({ id: agentWakeupRequests.id }).from(agentWakeupRequests)
          .where(and(eq(agentWakeupRequests.companyId, claimed.companyId), eq(agentWakeupRequests.idempotencyKey, key)));
        if (!receipts.length) throw new Error("Completion wake returned no run or durable receipt");
      }
      if (run) await db.update(deliveries).set({ targetRunId: run.id, status: "queued" })
        .where(and(eq(deliveries.id, id), inArray(deliveries.status, [...pending]), sql`${deliveries.targetRunId} is null`));
    } catch (error) {
      const receipts = await db.select({ id: agentWakeupRequests.id }).from(agentWakeupRequests)
        .where(and(eq(agentWakeupRequests.companyId, claimed.companyId), eq(agentWakeupRequests.idempotencyKey, `chat-completion:${id}:${claimed.attempts}`)));
      await db.update(deliveries).set({ error: error instanceof Error ? error.message : String(error),
        ...(receipts.length ? {} : { attempts: claimed.attempts + 1,
          status: claimed.attempts + 1 >= MAX_ATTEMPTS ? "exhausted" as const : "pending" as const }) })
        .where(and(eq(deliveries.id, id), inArray(deliveries.status, [...pending])));
    }
  }
  async function sweepPending(scope?: { companyId: string; taskId: string }) {
    const due = await db.select({ id: deliveries.id }).from(deliveries)
      .where(and(inArray(deliveries.status, [...pending]), lte(deliveries.nextAttemptAt, new Date()),
        ...(scope ? [eq(deliveries.companyId, scope.companyId), eq(deliveries.taskId, scope.taskId)] : [])))
      .orderBy(asc(deliveries.nextAttemptAt)).limit(100);
    for (const row of due) await deliver(row.id);
  }
  async function hasPending() {
    return (await db.select({ id: deliveries.id }).from(deliveries)
      .where(inArray(deliveries.status, [...pending])).limit(1)).length > 0;
  }
  return { deliver, sweepPending, hasPending };
}

/** One recursive company-scoped query for all task, descendant and workspace facts. */
export async function listChatHandoffs(db: Db, companyId: string, conversationId: string, includeAttention = true): Promise<ChatHandoffTaskSummary[]> {
  const rows = await db.execute(sql`
    with recursive tree as (
      select h.task_id as root_id, i.id, i.parent_id, i.status from chat_task_handoffs h
      join issues i on i.id = h.task_id and i.company_id = h.company_id
      where h.company_id = ${companyId} and h.conversation_id = ${conversationId}
      union
      select t.root_id, i.id, i.parent_id, i.status from tree t
      join issues i on i.parent_id = t.id and i.company_id = ${companyId}
    ), live as (
      select distinct native_issue_id as id from heartbeat_runs where company_id = ${companyId}
      and status in ('queued', 'scheduled_retry', 'running')
      union select i.id from issues i join heartbeat_runs r on r.id = i.execution_run_id
      and r.company_id = i.company_id where i.company_id = ${companyId} and r.status in ('queued', 'scheduled_retry', 'running')
    ), counts as (
      select t.root_id, count(*) filter (where t.id <> t.root_id)::int as total,
      count(*) filter (where t.id <> t.root_id and t.status = 'done')::int as done,
      count(*) filter (where t.id <> t.root_id and l.id is not null)::int as live
      from tree t left join live l on l.id = t.id group by t.root_id
    ), artifacts as (
      select issue_id, 'documents' as kind from issue_documents where company_id = ${companyId}
      union all select issue_id, 'attachments' from issue_attachments where company_id = ${companyId}
      union all select issue_id, 'workProducts' from issue_work_products where company_id = ${companyId}
    ), delivery_counts as (
      select issue_id, count(*) filter (where kind = 'documents')::int as documents,
      count(*) filter (where kind = 'attachments')::int as attachments,
      count(*) filter (where kind = 'workProducts')::int as products from artifacts group by issue_id
    )
    select i.id as "issueId", i.identifier, i.title, i.status, i.priority, i.assignee_agent_id as "assigneeAgentId",
      i.updated_at as "updatedAt", i.completed_at as "completedAt", i.parent_id as "parentId", i.project_id as "projectId",
      p.name as "projectName", c.done as "subtaskDoneCount", c.total as "subtaskTotalCount",
      (l.id is not null) as "isLive", c.live as "liveDescendantCount", i.execution_workspace_id as "executionWorkspaceId",
      case when e.id is not null then e.branch_name else w.repo_ref end as "workspaceBranch",
      case when e.id is not null then e.cwd else w.cwd end as "workspaceCwd",
      json_build_object('documents', coalesce(d.documents,0), 'attachments', coalesce(d.attachments,0),
        'workProducts', coalesce(d.products,0), 'total', coalesce(d.documents,0)+coalesce(d.attachments,0)+coalesce(d.products,0)) as "deliverableCounts",
      h.created_at as "handoffCreatedAt"
    from chat_task_handoffs h join issues i on i.id = h.task_id and i.company_id = h.company_id
    join counts c on c.root_id = i.id left join live l on l.id = i.id
    left join projects p on p.id = i.project_id and p.company_id = i.company_id
    left join execution_workspaces e on e.id = i.execution_workspace_id and e.company_id = i.company_id
    left join project_workspaces w on w.id = i.project_workspace_id and w.company_id = i.company_id
    left join delivery_counts d on d.issue_id = i.id
    where h.company_id = ${companyId} and h.conversation_id = ${conversationId}
    order by h.created_at desc, i.id`);
  const summaries = Array.from(rows) as unknown as ChatHandoffTaskSummary[];
  let stoppedIssueIds = new Set<string>();
  if (includeAttention && summaries.length) {
    const stopped = await db.execute(sql`with recursive ancestry as (
      select id as root_id, id, parent_id, origin_id from issues where company_id = ${companyId}
        and id in (${sql.join(summaries.map(row => sql`${row.issueId}::uuid`), sql`,`)})
      union select a.root_id, i.id, i.parent_id, i.origin_id from ancestry a join issues i on i.id = a.parent_id
        and i.company_id = ${companyId}
    ) select distinct a.root_id as id from ancestry a where
      exists (select 1 from issue_tree_holds h where h.company_id = ${companyId} and h.root_issue_id = a.id and h.mode = 'pause' and h.status = 'active')
      or exists (select 1 from workflow_runs w where w.company_id = ${companyId} and w.status in ('paused','waiting_human','cancelled')
        and (w.issue_id = a.root_id or w.id::text = a.origin_id))`);
    stoppedIssueIds = new Set(Array.from(stopped).map(row => String(row.id)));
  }
  const attention = includeAttention && summaries.length ? await executiveProxyAttentionForIssues(db, companyId, summaries.map(row => row.issueId), stoppedIssueIds) : new Map();
  return summaries.map(row => ({ ...row, updatedAt: new Date(row.updatedAt), completedAt: row.completedAt ? new Date(row.completedAt) : null, handoffCreatedAt: new Date(row.handoffCreatedAt), proxyAttention: attention.get(row.issueId) ?? null }));
}

/** Store a link to the original incident, never a second actionable copy of it. */
export async function recordChatEscalation(tx: Connection, input: {
  companyId: string; issueId: string; eventId: string; summary: string; attempts?: number;
}) {
  const ancestors = await tx.execute(sql`with recursive ancestry as (
    select id, parent_id from issues where id = ${input.issueId} and company_id = ${input.companyId}
    union select i.id, i.parent_id from issues i join ancestry a on i.id = a.parent_id where i.company_id = ${input.companyId}
  ) select distinct h.conversation_id as id from ancestry a join chat_task_handoffs h on h.task_id = a.id
    and h.company_id = ${input.companyId}`);
  for (const audience of ancestors) {
    const [source] = await tx.select().from(issues).where(and(eq(issues.id, String(audience.id)), eq(issues.companyId, input.companyId))).for("update");
    if (!source?.conversationUserId) continue;
    const inserted = await tx.insert(issueComments).values({ companyId: input.companyId, issueId: source.id,
      authorType: "system", authorUserId: "system:chat-lifecycle",
      clientRequestId: `chat-l2:${input.eventId}`, conversationSessionGeneration: source.conversationSessionGeneration,
      body: `L2 · Human decision required\n\n${input.summary}\n${input.attempts === undefined ? '' : `Proxy attempts: ${input.attempts}\n`}\n[Open original task and decision](/issues/${input.issueId}). Resolve or archive the original item; this notice is a reference.`,
    }).onConflictDoNothing().returning({ id: issueComments.id });
    if (!inserted.length) continue;
    await tx.update(issues).set({ updatedAt: new Date() }).where(eq(issues.id, source.id));
  }
}
