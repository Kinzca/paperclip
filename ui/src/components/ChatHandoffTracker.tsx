import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isUuidLike } from "@paperclipai/shared";
import { agentChatsApi } from "@/api/agentChats";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import { beginLocalInboxArchive, confirmLocalInboxArchive, removeIssueFromInboxCaches, invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { Link } from "@/lib/router";
import { uiText, useUiLocale } from "@/i18n/ui";
import { Button } from "./ui/button";

export function ChatHandoffTracker({ chatId, companyId, userId }: { chatId?: string; companyId: string; userId: string | null }) {
  useUiLocale();
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["chat-handoffs", companyId, userId, chatId], queryFn: () => agentChatsApi.listHandoffs(chatId!), enabled: !!chatId && isUuidLike(chatId), refetchInterval: 5000 });
  const tasks = query.data ?? [];
  const archived = useQuery({ queryKey: ["chat-handoff-archives", companyId, userId], queryFn: () => issuesApi.listAllArchivedChats(companyId, {}), enabled: !!chatId && isUuidLike(chatId) && tasks.some(task => task.status === "done") });
  const archivedIds = new Set((archived.data ?? []).map(task => task.id));
  const accept = useMutation({ mutationFn: async (id: string) => {
    await issuesApi.markRead(id);
    await issuesApi.archiveFromInbox(id, true, true);
  }, onSuccess: async (_result, id) => {
    beginLocalInboxArchive(companyId, id);
    removeIssueFromInboxCaches(client, companyId, id);
    confirmLocalInboxArchive(companyId, id);
    await Promise.all([
      invalidateInboxIssueQueries(client, companyId),
      client.invalidateQueries({ queryKey: ["chat-handoffs", companyId, userId, chatId] }),
      client.invalidateQueries({ queryKey: ["chat-handoff-archives", companyId, userId] }),
      client.invalidateQueries({ queryKey: queryKeys.agentChats.list(companyId, userId) }),
      client.invalidateQueries({ queryKey: ["archived-chats", companyId] }),
    ]);
  } });
  const activeTasks = tasks.filter(task => !archivedIds.has(task.issueId));
  const running = activeTasks.filter(task => task.isLive || task.liveDescendantCount > 0).length;
  const done = activeTasks.filter(task => task.status === "done").length;
  return <div className="contents">
    <div className="ml-auto flex shrink-0 items-center justify-end gap-2">
      {activeTasks.length > 0 && <Button variant="outline" size="sm" onClick={() => setOpen(value => !value)}>{done > 0 && running === 0 ? uiText("Awaiting acceptance {{count}}", { count: done }) : uiText("Running {{running}} · {{done}}/{{total}}", { running, done, total: activeTasks.length })}</Button>}
      <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>{uiText(open ? "Close handoff tracker" : "Open handoff tracker")}</Button>
    </div>
    {open && <aside aria-label={uiText("Topic handoffs and worktrees")} onKeyDown={event => { if (event.key === "Escape") setOpen(false); }} className="fixed inset-y-0 right-0 z-40 flex w-80 max-w-full flex-col gap-3 overflow-y-auto border-l border-border bg-background p-4 shadow-lg">
      <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>{uiText("Close handoff tracker")}</Button>
      <h2 className="text-sm font-semibold">{uiText("Topic handoffs and worktrees")}</h2>
      {!chatId || !isUuidLike(chatId) ? <p className="text-sm text-muted-foreground">{uiText("Send your first message and delegate work to track tasks and worktrees here.")}</p> : query.error ? <p role="alert" className="text-sm text-destructive">{query.error.message}</p> : query.isPending ? <p>{uiText("Loading…")}</p> : !tasks.length ? <p>{uiText("No handoff tasks yet")}</p> : tasks.map(task => <article key={task.issueId} className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm">
        <Link to={`/issues/${task.identifier ?? task.issueId}`} className="font-medium">{task.identifier} {task.title}</Link>
        <p>{uiText(task.status)} · {task.subtaskDoneCount}/{task.subtaskTotalCount} {(task.isLive || task.liveDescendantCount > 0) && <span className="text-primary motion-safe:animate-pulse">{uiText("Live")} · {task.liveDescendantCount}</span>}</p>
        {task.projectName && <p>{task.projectName}</p>}
        {task.workspaceBranch && <p className="break-all font-mono">{uiText("Git branch")}: {task.workspaceBranch}</p>}
        {task.workspaceCwd && <p className="break-all font-mono">{uiText("Worktree path")}: {task.workspaceCwd}</p>}
        <p>{uiText("Deliverables")}: {task.deliverableCounts.total}</p>
        {task.proxyAttention && <p>{uiText(task.proxyAttention.escalatedAt ? "Escalated to owner" : "Proxy handling")}</p>}
        {task.executionWorkspaceId && <Link to={`/execution-workspaces/${task.executionWorkspaceId}`}>{uiText("View workspace")}</Link>}
        {archivedIds.has(task.issueId) && <p className="text-muted-foreground">{uiText("Archived")}</p>}
        {task.status === "done" && !task.isLive && !task.liveDescendantCount && archived.isSuccess && !archivedIds.has(task.issueId) && <Button variant="outline" size="sm" disabled={accept.isPending} onClick={() => accept.mutate(task.issueId)}>{uiText("Accept and archive")}</Button>}
      </article>)}
      {archived.error && <p role="alert" className="text-sm text-destructive">{archived.error.message}</p>}
      {accept.error && <p role="alert" className="text-sm text-destructive">{accept.error.message}</p>}
    </aside>}
  </div>;
}
