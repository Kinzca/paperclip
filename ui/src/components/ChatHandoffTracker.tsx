import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isUuidLike, type ChatHandoffTaskSummary } from "@paperclipai/shared";
import { agentChatsApi } from "@/api/agentChats";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import { beginLocalInboxArchive, confirmLocalInboxArchive, removeIssueFromInboxCaches, invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { Link } from "@/lib/router";
import { uiText, useUiLocale } from "@/i18n/ui";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { PanelsTopLeft, ListFilter, X, Maximize2, Minimize2, Copy } from "lucide-react";

import { handoffIsActive } from "./ChatHandoffStrip";

type TrackerActions = {
  tasks: ChatHandoffTaskSummary[];
  archivableIds: string[];
  accepting: boolean;
  error: Error | null;
  acceptAll: (ids: string[]) => void;
  openWorkbench: (id?: string) => void;
};

export function ChatHandoffTracker({ chatId, companyId, userId, children, details }: { chatId?: string; companyId: string; userId: string | null; details?: ReactNode; children?: (controls: ReactNode, actions: TrackerActions) => ReactNode }) {
  useUiLocale();
  const [panel, setPanel] = useState<"closed" | "floating" | "workbench">("closed");
  const open = panel === "workbench";
  const floating = panel === "floating";
  const [wide, setWide] = useState(false);
  const [tab, setTab] = useState("handoffs");
  const [search, setSearch] = useState("");
  const [copyError, setCopyError] = useState<string | null>(null);
  const [selectedTask, setSelectedTask] = useState<string>();
  const selectedArticle = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open && selectedTask) selectedArticle.current?.scrollIntoView?.({ block: "nearest" });
  }, [open, selectedTask]);
  function openWorkbench(id?: string) {
    setSearch("");
    setTab("handoffs");
    setSelectedTask(id);
    setPanel("workbench");
  }
  const workbenchToggle = useRef<HTMLButtonElement>(null);
  const floatingToggle = useRef<HTMLButtonElement>(null);
  function closeWorkbench() {
    workbenchToggle.current?.focus();
    setPanel("closed");
  }
  function closeFloating() {
    floatingToggle.current?.focus();
    setPanel("closed");
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyError(null);
    } catch {
      setCopyError(uiText("Could not copy. Select and copy the text manually."));
    }
  }
  const tabs = [{ id: "handoffs", label: "Handoffs & worktrees" }, { id: "details", label: "Conversation details" }];
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["chat-handoffs", companyId, userId, chatId], queryFn: () => agentChatsApi.listHandoffs(chatId!), enabled: !!chatId && isUuidLike(chatId), refetchInterval: query => query.state.data?.length && !query.state.data.some(handoffIsActive) ? 15_000 : 5000 });
  const tasks = query.data ?? [];
  const filter = search.trim().toLocaleLowerCase();
  const matchingTasks = tasks.filter(task =>
    [task.identifier, task.title, task.projectName, task.workspaceBranch, task.workspaceCwd]
      .some(value => value?.toLocaleLowerCase().includes(filter)),
  );
  const archived = useQuery({ queryKey: ["chat-handoff-archives", companyId, userId], queryFn: () => issuesApi.listAllArchivedChats(companyId, {}), enabled: !!chatId && isUuidLike(chatId) && tasks.some(task => task.status === "done") });
  const archivedIds = new Set((archived.data ?? []).map(task => task.id));
  const archivableIds = archived.isSuccess
    ? tasks.filter(task => task.status === "done" && !handoffIsActive(task) && !archivedIds.has(task.issueId)).map(task => task.issueId)
    : [];
  const accept = useMutation({
    mutationFn: async ({ ids, markRead }: { ids: string[]; markRead?: boolean }) => {
      let failure: unknown;
      for (const id of ids) {
        try {
          if (markRead) await issuesApi.markRead(id);
          await issuesApi.archiveFromInbox(id, true, true);
          beginLocalInboxArchive(companyId, id);
          removeIssueFromInboxCaches(client, companyId, id);
          confirmLocalInboxArchive(companyId, id);
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure) throw failure;
    },
    onSettled: async () => {
      await Promise.all([
        invalidateInboxIssueQueries(client, companyId),
        client.invalidateQueries({ queryKey: ["chat-handoffs", companyId, userId, chatId] }),
        client.invalidateQueries({ queryKey: ["chat-handoff-archives", companyId, userId] }),
        client.invalidateQueries({ queryKey: queryKeys.agentChats.list(companyId, userId) }),
        client.invalidateQueries({ queryKey: ["archived-chats", companyId] }),
      ]);
    },
  });
  const activeTasks = tasks.filter(task => !archivedIds.has(task.issueId));
  const running = activeTasks.filter(task => task.isLive || task.liveDescendantCount > 0).length;
  const done = activeTasks.filter(task => task.status === "done").length;
  const controls = (
    <div className="ml-auto flex shrink-0 items-center justify-end gap-1">
      <Button ref={floatingToggle} variant="ghost" size="icon-sm" title={uiText("Outputs & tasks")} aria-label={uiText("Outputs & tasks")} aria-pressed={floating} onClick={() => setPanel(floating ? "closed" : "floating")}><ListFilter className="size-4" /></Button>
      <Button ref={workbenchToggle} variant="ghost" size="icon-sm" title={uiText(open ? "Close handoff tracker" : "Open handoff tracker")} aria-label={uiText(open ? "Close handoff tracker" : "Open handoff tracker")} aria-expanded={open} onClick={() => setPanel(open ? "closed" : "workbench")} className="relative"><PanelsTopLeft className="size-4" />{running > 0 && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-primary motion-safe:animate-pulse" />}</Button>
    </div>
  );
  return <div className="agent-chat-desktop flex h-full min-h-0 min-w-0" data-workbench={floating ? "floating" : open ? wide ? "wide" : "normal" : "closed"}>
    <div className="chat-conversation-content flex min-h-0 min-w-0 flex-1 flex-col">{children ? children(controls, { tasks, archivableIds, accepting: accept.isPending, error: accept.error, acceptAll: ids => accept.mutate({ ids }), openWorkbench }) : controls}</div>
    <div className="chat-handoff-column min-h-0 min-w-0 overflow-hidden" inert={panel === "closed"}>
      {floating && <aside aria-label={uiText("Outputs & tasks")} className="chat-floating-card appearance-elevated sticky top-4 mx-2 my-4 flex flex-col gap-3 p-3 text-sm" onKeyDown={event => { if (event.key === "Escape") closeFloating(); }}>
        <div className="flex items-center justify-between"><h2 className="text-xs text-muted-foreground">{uiText("Outputs & tasks")}</h2><Button variant="ghost" size="icon-xs" aria-label={uiText("Close")} onClick={closeFloating}><X className="size-3" /></Button></div>
        {query.error && <p role="alert" className="text-destructive">{query.error.message}</p>}
        {query.isFetching && !query.data && <p className="text-muted-foreground">{uiText("Loading…")}</p>}
        {!activeTasks.length && !query.isFetching && <p className="text-muted-foreground">{uiText("No tasks or outputs yet")}</p>}
        {activeTasks.slice(0, 3).map(task => <div key={task.issueId} className="flex flex-col gap-1"><Link to={`/issues/${task.identifier ?? task.issueId}`} className="truncate">{task.identifier} {task.title}</Link><span className="text-xs text-muted-foreground">{task.subtaskDoneCount}/{task.subtaskTotalCount} · {uiText("Deliverables")}: {task.deliverableCounts.total}{(task.isLive || task.liveDescendantCount > 0) && <span className="ml-2 text-primary motion-safe:animate-pulse">{uiText("Live")}</span>}</span>{task.status === "done" && !task.isLive && !task.liveDescendantCount && archived.isSuccess && <Button size="sm" variant="ghost" disabled={accept.isPending} onClick={() => accept.mutate({ ids: [task.issueId], markRead: true })}>{uiText("Accept and archive")}</Button>}</div>)}
        <div className="flex flex-col gap-2 border-t border-border/40 pt-3"><h3 className="text-xs text-muted-foreground">{uiText("Worktrees & sources")}</h3>{activeTasks.slice(0, 2).map(task => <div key={task.issueId} className="flex flex-col gap-1"><span className="truncate">{task.projectName}</span><span className="truncate font-mono text-xs text-muted-foreground" title={task.workspaceCwd ?? undefined}>{task.workspaceBranch ?? task.workspaceCwd}</span>{task.executionWorkspaceId && <Link to={`/execution-workspaces/${task.executionWorkspaceId}`}>{uiText("View workspace")}</Link>}</div>)}<Button variant="ghost" size="sm" className="justify-start px-0" onClick={() => { workbenchToggle.current?.focus(); setPanel("workbench"); }}>{uiText("View all")}</Button></div>
        {accept.error && <p role="alert" className="text-destructive">{accept.error.message}</p>}
      </aside>}
      <aside
        aria-label={uiText("Topic handoffs and worktrees")}
        aria-hidden={!open || undefined}
        inert={!open}
        data-collapsed={!open}
        onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) closeWorkbench(); }}
        className={`chat-workbench h-full overflow-hidden ${wide ? "chat-workbench-wide" : ""}`}
      >
        <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
          <div className="flex items-center gap-1">
            <div role="tablist" aria-label={uiText("Topic handoffs and worktrees")} className="flex min-w-0 flex-1 gap-1">{tabs.map(item => <Button key={item.id} role="tab" aria-selected={tab === item.id} title={uiText(item.label)} variant={tab === item.id ? "secondary" : "ghost"} size="sm" className="min-w-0 flex-1 px-2 text-xs" onClick={() => setTab(item.id)}><span className="truncate">{uiText(item.label)}</span></Button>)}</div>
            <Button variant="ghost" size="icon-sm" aria-label={uiText(wide ? "Restore width" : "Expand workbench")} onClick={() => setWide(!wide)}>{wide ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}</Button>
            <Button variant="ghost" size="icon-sm" aria-label={uiText("Close handoff tracker")} onClick={closeWorkbench}><X className="size-4" /></Button>
          </div>
          {tab === "handoffs" && <Input className="rounded-full border-0 bg-muted" aria-label={uiText("Search tasks, branches or files")} placeholder={uiText("Search tasks, branches or files")} value={search} onChange={event => setSearch(event.target.value)} />}
          {tab === "details" ? (
            <div className="min-h-0 flex-1">
              {open && (details ?? (
                <div className="flex flex-col gap-3 rounded-xl bg-muted/40 p-4 text-sm">
                  <p className="break-all font-mono text-xs text-muted-foreground">{chatId && isUuidLike(chatId) ? chatId : uiText("New chat")}</p>
                  <p>{uiText("Running {{running}} · {{done}}/{{total}}", { running, done, total: activeTasks.length })}</p>
                </div>
              ))}
            </div>
          ) : <>
          {!chatId || !isUuidLike(chatId) ? <p className="text-sm text-muted-foreground">{uiText("Send your first message and delegate work to track tasks and worktrees here.")}</p> : query.error ? <p role="alert" className="text-sm text-destructive">{query.error.message}</p> : query.isPending ? <p>{uiText("Loading…")}</p> : !tasks.length ? <p>{uiText("No handoff tasks yet")}</p> : !matchingTasks.length ? <p>{uiText("No matching tasks.")}</p> : matchingTasks.map(task => <article key={task.issueId} ref={selectedTask === task.issueId ? selectedArticle : undefined} className="flex flex-col gap-2 rounded-xl bg-muted/40 p-4 text-sm">
            <Link to={`/issues/${task.identifier ?? task.issueId}`} className="font-medium">{task.identifier} {task.title}</Link>
            <p>{uiText(task.status)} · {task.subtaskDoneCount}/{task.subtaskTotalCount} {(task.isLive || task.liveDescendantCount > 0) && <span className="text-primary motion-safe:animate-pulse">{uiText("Live")} · {task.liveDescendantCount}</span>}</p>
            {task.projectName && <p>{task.projectName}</p>}
            {task.workspaceBranch && <p className="break-all font-mono">{uiText("Git branch")}: {task.workspaceBranch} <Button variant="ghost" size="icon-xs" aria-label={uiText("Copy Git branch")} onClick={() => copy(task.workspaceBranch!)}><Copy className="size-3" /></Button></p>}
            {task.workspaceCwd && <p className="break-all font-mono">{uiText("Worktree path")}: {task.workspaceCwd} <Button variant="ghost" size="icon-xs" aria-label={uiText("Copy worktree path")} onClick={() => copy(task.workspaceCwd!)}><Copy className="size-3" /></Button></p>}
            <p>{uiText("Deliverables")}: {task.deliverableCounts.total}</p>
            {task.proxyAttention && <p>{uiText(task.proxyAttention.escalatedAt ? "Escalated to owner" : "Proxy handling")}</p>}
            {task.executionWorkspaceId && <Link to={`/execution-workspaces/${task.executionWorkspaceId}`}>{uiText("View workspace")}</Link>}
            {archivedIds.has(task.issueId) && <p className="text-muted-foreground">{uiText("Archived")}</p>}
            {task.status === "done" && !task.isLive && !task.liveDescendantCount && archived.isSuccess && !archivedIds.has(task.issueId) && <Button variant="outline" size="sm" disabled={accept.isPending} onClick={() => accept.mutate({ ids: [task.issueId], markRead: true })}>{uiText("Accept and archive")}</Button>}
          </article>)}
          </>}
          {copyError && <p role="alert" className="text-sm text-destructive">{copyError}</p>}
          {archived.error && <p role="alert" className="text-sm text-destructive">{archived.error.message}</p>}
          {accept.error && <p role="alert" className="text-sm text-destructive">{accept.error.message}</p>}
        </div>
      </aside>
    </div>
  </div>;
}
