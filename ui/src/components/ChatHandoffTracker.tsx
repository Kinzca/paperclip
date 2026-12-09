import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isUuidLike } from "@paperclipai/shared";
import { agentChatsApi } from "@/api/agentChats";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import { beginLocalInboxArchive, confirmLocalInboxArchive, removeIssueFromInboxCaches, invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { Link } from "@/lib/router";
import { uiText, useUiLocale } from "@/i18n/ui";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { PanelsTopLeft, ListFilter, X, Maximize2, Minimize2, Copy, FolderGit2, ListChecks, Info } from "lucide-react";

export function ChatHandoffTracker({ chatId, companyId, userId, onPanelChange, details, onNewTask }: { chatId?: string; companyId: string; userId: string | null; details?: ReactNode; onNewTask?: () => void; onPanelChange?: (size: "closed" | "normal" | "wide") => void }) {
  useUiLocale();
  const [open, setOpen] = useState(false);
  const [floating, setFloating] = useState(false);
  const [wide, setWide] = useState(false);
  const [tab, setTab] = useState("handoffs");
  const [search, setSearch] = useState("");
  const [copyError, setCopyError] = useState<string | null>(null);
  function panel(next: boolean) { setOpen(next); setFloating(false); onPanelChange?.(next ? wide ? "wide" : "normal" : "closed"); }
  const tabs = [{ id: "handoffs", label: "Handoffs & worktrees", icon: FolderGit2 }, { id: "outputs", label: "Tasks & deliverables", icon: ListChecks }, { id: "details", label: "Conversation details", icon: Info }];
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
    <div className="ml-auto flex shrink-0 items-center justify-end gap-1">
      <Button variant="ghost" size="icon-sm" title={uiText("Outputs & tasks")} aria-label={uiText("Outputs & tasks")} aria-pressed={floating} onClick={() => { panel(false); setFloating(!floating); }}><ListFilter className="size-4" /></Button>
      <Button variant="ghost" size="icon-sm" title={uiText(open ? "Close handoff tracker" : "Open handoff tracker")} aria-label={uiText(open ? "Close handoff tracker" : "Open handoff tracker")} aria-expanded={open} onClick={() => panel(!open)} className="relative"><PanelsTopLeft className="size-4" />{running > 0 && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-primary motion-safe:animate-pulse" />}</Button>
    </div>
    {floating && <aside aria-label={uiText("Outputs & tasks")} className="chat-floating-card absolute right-4 top-14 z-30 flex w-64 flex-col gap-4 rounded-2xl border border-border/40 bg-popover p-4 text-sm shadow-lg">
      <div className="flex items-center justify-between"><h2 className="text-xs text-muted-foreground">{uiText("Outputs & tasks")}</h2><Button variant="ghost" size="icon-xs" aria-label={uiText("Close")} onClick={() => setFloating(false)}><X className="size-3" /></Button></div>
      {query.error && <p role="alert" className="text-destructive">{query.error.message}</p>}
      {query.isFetching && !query.data && <p className="text-muted-foreground">{uiText("Loading…")}</p>}
      {!activeTasks.length && !query.isFetching && <p className="text-muted-foreground">{uiText("No tasks or outputs yet")}</p>}
      {activeTasks.slice(0, 3).map(task => <div key={task.issueId} className="flex flex-col gap-1"><Link to={`/issues/${task.identifier ?? task.issueId}`} className="truncate">{task.identifier} {task.title}</Link><span className="text-xs text-muted-foreground">{task.subtaskDoneCount}/{task.subtaskTotalCount} · {uiText("Deliverables")}: {task.deliverableCounts.total}{(task.isLive || task.liveDescendantCount > 0) && <span className="ml-2 text-primary motion-safe:animate-pulse">{uiText("Live")}</span>}</span>{task.status === "done" && !task.isLive && !task.liveDescendantCount && archived.isSuccess && <Button size="sm" variant="ghost" disabled={accept.isPending} onClick={() => accept.mutate(task.issueId)}>{uiText("Accept and archive")}</Button>}</div>)}
      <div className="flex flex-col gap-2 border-t border-border/40 pt-3"><h3 className="text-xs text-muted-foreground">{uiText("Worktrees & sources")}</h3>{activeTasks.slice(0, 2).map(task => <div key={task.issueId} className="flex flex-col gap-1"><span className="truncate">{task.projectName}</span><span className="truncate font-mono text-xs text-muted-foreground" title={task.workspaceCwd ?? undefined}>{task.workspaceBranch ?? task.workspaceCwd}</span>{task.executionWorkspaceId && <Link to={`/execution-workspaces/${task.executionWorkspaceId}`}>{uiText("View workspace")}</Link>}</div>)}<Button variant="ghost" size="sm" className="justify-start px-0" onClick={() => panel(true)}>{uiText("View all")}</Button></div>
      {accept.error && <p role="alert" className="text-destructive">{accept.error.message}</p>}
    </aside>}
    {open && <aside aria-label={uiText("Topic handoffs and worktrees")} onKeyDown={event => { if (event.key === "Escape") panel(false); }} className={`chat-workbench absolute inset-y-0 right-0 z-30 flex flex-col gap-4 overflow-y-auto border-l border-border/50 bg-background p-4 ${wide ? "chat-workbench-wide" : ""}`}>
      <div className="flex items-center gap-1">
        <div role="tablist" aria-label={uiText("Topic handoffs and worktrees")} className="flex min-w-0 flex-1 gap-1">{tabs.map(item => <Button key={item.id} role="tab" aria-selected={tab === item.id} title={uiText(item.label)} variant={tab === item.id ? "secondary" : "ghost"} size="sm" className="min-w-0 flex-1 px-2 text-xs" onClick={() => setTab(item.id)}><span className="truncate">{uiText(item.label)}</span></Button>)}</div>
        <Button variant="ghost" size="icon-sm" aria-label={uiText(wide ? "Restore width" : "Expand workbench")} onClick={() => { setWide(!wide); onPanelChange?.(wide ? "normal" : "wide"); }}>{wide ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}</Button>
        <Button variant="ghost" size="icon-sm" aria-label={uiText("Close handoff tracker")} onClick={() => panel(false)}><X className="size-4" /></Button>
      </div>
      <h2 className="text-sm font-medium">{uiText(tabs.find(item => item.id === tab)!.label)}</h2>
      <Input className="rounded-full border-0 bg-muted" aria-label={uiText("Search tasks, branches or files")} placeholder={uiText("Search tasks, branches or files")} value={search} onChange={event => setSearch(event.target.value)} />
      {tab === "details" ? details ?? <div className="flex flex-col gap-3 rounded-xl bg-muted/40 p-4 text-sm"><p>{uiText("Conversation details")}</p><p className="break-all font-mono text-xs text-muted-foreground">{chatId && isUuidLike(chatId) ? chatId : uiText("New chat")}</p><p>{uiText("Running {{running}} · {{done}}/{{total}}", { running, done, total: activeTasks.length })}</p></div> : <>
      {!tasks.length && <div className="grid grid-cols-2 gap-2">{onNewTask && <Button variant="ghost" className="h-auto justify-start rounded-xl bg-muted/40 p-4" onClick={onNewTask}>{uiText("New Task")}</Button>}{[{ path: "/issues", label: "Task ledger" }, { path: "/workspaces", label: "Workspace changes" }, { path: "/inbox", label: "Inbox" }].map(item => <Link key={item.label} to={item.path} className="flex items-center rounded-xl bg-muted/40 p-4 text-sm hover:bg-accent">{uiText(item.label)}</Link>)}</div>}
      {!chatId || !isUuidLike(chatId) ? <p className="text-sm text-muted-foreground">{uiText("Send your first message and delegate work to track tasks and worktrees here.")}</p> : query.error ? <p role="alert" className="text-sm text-destructive">{query.error.message}</p> : query.isPending ? <p>{uiText("Loading…")}</p> : !tasks.length ? <p>{uiText("No handoff tasks yet")}</p> : tasks.filter(task => `${task.identifier} ${task.title} ${task.projectName} ${task.workspaceBranch} ${task.workspaceCwd}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())).map(task => <article key={task.issueId} className="flex flex-col gap-2 rounded-xl bg-muted/40 p-4 text-sm">
        <Link to={`/issues/${task.identifier ?? task.issueId}`} className="font-medium">{task.identifier} {task.title}</Link>
        <p>{uiText(task.status)} · {task.subtaskDoneCount}/{task.subtaskTotalCount} {(task.isLive || task.liveDescendantCount > 0) && <span className="text-primary motion-safe:animate-pulse">{uiText("Live")} · {task.liveDescendantCount}</span>}</p>
        {task.projectName && <p>{task.projectName}</p>}
        {task.workspaceBranch && <p className="break-all font-mono">{uiText("Git branch")}: {task.workspaceBranch}</p>}
        {task.workspaceCwd && <p className="break-all font-mono">{uiText("Worktree path")}: {task.workspaceCwd} <Button variant="ghost" size="icon-xs" aria-label={uiText("Copy worktree path")} onClick={async () => { try { await navigator.clipboard.writeText(task.workspaceCwd!); setCopyError(null); } catch { setCopyError(uiText("Could not copy path. Select and copy it manually.")); } }}><Copy className="size-3" /></Button></p>}
        <p>{uiText("Deliverables")}: {task.deliverableCounts.total}</p>
        {task.proxyAttention && <p>{uiText(task.proxyAttention.escalatedAt ? "Escalated to owner" : "Proxy handling")}</p>}
        {task.executionWorkspaceId && <Link to={`/execution-workspaces/${task.executionWorkspaceId}`}>{uiText("View workspace")}</Link>}
        {archivedIds.has(task.issueId) && <p className="text-muted-foreground">{uiText("Archived")}</p>}
        {task.status === "done" && !task.isLive && !task.liveDescendantCount && archived.isSuccess && !archivedIds.has(task.issueId) && <Button variant="outline" size="sm" disabled={accept.isPending} onClick={() => accept.mutate(task.issueId)}>{uiText("Accept and archive")}</Button>}
      </article>)}
      </>}
      {copyError && <p role="alert" className="text-sm text-destructive">{copyError}</p>}
      {archived.error && <p role="alert" className="text-sm text-destructive">{archived.error.message}</p>}
      {accept.error && <p role="alert" className="text-sm text-destructive">{accept.error.message}</p>}
    </aside>}
  </div>;
}
