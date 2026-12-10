import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isUuidLike, type ChatHandoffTaskSummary } from "@paperclipai/shared";
import { agentChatsApi } from "@/api/agentChats";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import { handoffIsActive, handoffIsBlocked, handoffLiveCount } from "@/lib/chatHandoffs";
import { beginLocalInboxArchive, confirmLocalInboxArchive, removeIssueFromInboxCaches, invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { Link } from "@/lib/router";
import { uiText, useUiLocale } from "@/i18n/ui";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { PanelsTopLeft, ListFilter, X, Maximize2, Minimize2, Copy, Check, CheckCheck, CheckCircle2, AlertCircle, Circle, Loader2, GitBranch, LayoutList } from "lucide-react";

type TrackerActions = {
  tasks: ChatHandoffTaskSummary[];
  setChatActive: (active: boolean) => void;
  openWorkbench: (id?: string) => void;
};

export function ChatHandoffTracker({ chatId, freshChatAt, companyId, userId, children, details }: { chatId?: string; freshChatAt?: number; companyId: string; userId: string | null; details?: ReactNode; children?: (controls: ReactNode, actions: TrackerActions, floatingSlot: ReactNode) => ReactNode }) {
  useUiLocale();
  const [panel, setPanel] = useState<"closed" | "floating" | "workbench">("closed");
  const [chatActive, setChatActive] = useState(false);
  const persistedChatId = chatId && isUuidLike(chatId) ? chatId : undefined;
  const seenByChat = useRef(new Map<string, Set<string>>());
  const previousChat = useRef(persistedChatId);
  useEffect(() => {
    if (previousChat.current === persistedChatId) return;
    if (!previousChat.current && persistedChatId && !seenByChat.current.has(persistedChatId)) {
      seenByChat.current.set(persistedChatId, new Set());
    }
    previousChat.current = persistedChatId;
    setPanel("closed");
  }, [persistedChatId]);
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
  const isFreshChat = () => freshChatAt !== undefined && Date.now() - freshChatAt < 60_000;
  const freshChat = isFreshChat();
  const query = useQuery({
    queryKey: ["chat-handoffs", companyId, userId, persistedChatId],
    queryFn: () => agentChatsApi.listHandoffs(persistedChatId!),
    enabled: !!persistedChatId,
    refetchInterval: query => chatActive || isFreshChat()
      || query.state.data?.some(handoffIsActive) ? 5_000 : 15_000,
  });
  const tasks = query.data ?? [];
  const filter = search.trim().toLocaleLowerCase();
  const matchingTasks = tasks.filter(task =>
    [task.identifier, task.title, task.projectName, task.workspaceBranch, task.workspaceCwd]
      .some(value => value?.toLocaleLowerCase().includes(filter)),
  );
  const archived = useQuery({ queryKey: ["chat-handoff-archives", companyId, userId], queryFn: () => issuesApi.listAllArchivedChats(companyId, {}), enabled: !!persistedChatId && tasks.length > 0 });
  const archivedIds = new Set((archived.data ?? []).map(task => task.id));
  useEffect(() => {
    if (!persistedChatId || !query.isSuccess) return;
    const tasks = query.data;
    let seen = seenByChat.current.get(persistedChatId);
    if (!seen) {
      seen = new Set(freshChat ? [] : tasks.map(task => task.issueId));
      seenByChat.current.set(persistedChatId, seen);
    }
    // Hold new IDs until the archive lookup can distinguish dispatches from archived handoffs.
    if (!archived.isSuccess) return;
    const archivedIds = new Set(archived.data.map(task => task.id));
    const dispatched = tasks.some(task => !seen.has(task.issueId) && !archivedIds.has(task.issueId));
    for (const task of tasks) seen.add(task.issueId);
    if (dispatched) setPanel(current => current === "closed" ? "floating" : current);
  }, [persistedChatId, query.isSuccess, query.data, archived.isSuccess, archived.data, freshChat]);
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
        client.invalidateQueries({ queryKey: ["chat-handoffs", companyId, userId, persistedChatId] }),
        client.invalidateQueries({ queryKey: ["chat-handoff-archives", companyId, userId] }),
        client.invalidateQueries({ queryKey: queryKeys.agentChats.list(companyId, userId) }),
        client.invalidateQueries({ queryKey: ["archived-chats", companyId] }),
      ]);
    },
  });
  const activeTasks = tasks.filter(task => !archivedIds.has(task.issueId));
  const running = activeTasks.filter(task => handoffLiveCount(task) > 0).length;
  const blocked = activeTasks.filter(handoffIsBlocked).length;
  const done = activeTasks.filter(task => task.status === "done").length;
  const worktrees = new Map<string, ChatHandoffTaskSummary>();
  for (const task of activeTasks) {
    const { projectName, workspaceBranch, workspaceCwd } = task;
    if (!projectName && !workspaceBranch && !workspaceCwd) continue;
    const key = `${projectName ?? ""}\0${workspaceBranch ?? ""}\0${workspaceCwd ?? ""}`;
    const existing = worktrees.get(key);
    if (!existing || (!existing.executionWorkspaceId && task.executionWorkspaceId)) worktrees.set(key, task);
  }
  const summary = uiText("{{running}} running · {{blocked}} blocked · {{done}} done", { running, blocked, done });
  const priority = (task: ChatHandoffTaskSummary) =>
    handoffLiveCount(task) > 0 || task.status === "in_progress" ? 0
      : handoffIsBlocked(task) ? 1 : task.status === "done" ? 2 : 3;
  const visibleTasks = [...activeTasks].sort((a, b) => priority(a) - priority(b)).slice(0, 3);
  const indicator = blocked ? "blocked" : running ? "live" : undefined;
  const controls = (
    <div className="ml-auto flex shrink-0 items-center justify-end gap-1">
      <Button ref={floatingToggle} variant="ghost" size="icon-sm" title={uiText("Task handoffs")} aria-label={uiText("Task handoffs")}
        aria-description={indicator ? summary : undefined} aria-pressed={floating}
        onClick={() => setPanel(floating ? "closed" : "floating")} className="relative">
        <ListFilter className="size-4" />
        {indicator && <span aria-hidden className="chat-handoff-state absolute right-1 top-1 size-1.5 rounded-full bg-current motion-safe:data-[state=live]:animate-pulse" data-state={indicator} />}
      </Button>
      <Button ref={workbenchToggle} variant="ghost" size="icon-sm" title={uiText(open ? "Close handoff tracker" : "Open handoff tracker")} aria-label={uiText(open ? "Close handoff tracker" : "Open handoff tracker")} aria-expanded={open} onClick={() => setPanel(open ? "closed" : "workbench")}><PanelsTopLeft className="size-4" /></Button>
    </div>
  );
  const floatingSlot = (<div className="chat-floating-slot flex shrink-0" data-open={floating}>
{floating && <aside aria-label={uiText("Task handoffs")} className="chat-floating-card appearance-elevated self-start mx-2 mt-2 flex min-w-0 flex-1 flex-col gap-3 rounded-2xl border border-border/50 p-3.5 text-xs shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">{uiText("Task handoffs")}</h2>
        {activeTasks.length > 0 && <span title={summary} className="mr-auto text-muted-foreground tabular-nums">{visibleTasks.length}/{activeTasks.length}</span>}
        {archivableIds.length > 1 && <Button variant="ghost" size="icon-xs" disabled={accept.isPending}
          title={uiText("Accept & archive all")} aria-label={uiText("Accept & archive all")}
          onClick={() => accept.mutate({ ids: archivableIds })}><CheckCheck className="size-3.5" /></Button>}
        <Button variant="ghost" size="icon-xs" aria-label={uiText("Close")} onClick={closeFloating}><X className="size-3.5" /></Button>
      </div>
      {query.error && <p role="alert" className="text-destructive">{query.error.message}</p>}
      {query.isFetching && !query.data && <p className="text-muted-foreground">{uiText("Loading…")}</p>}
      {!activeTasks.length && !query.isFetching && <p className="text-muted-foreground">{uiText("No tasks or outputs yet")}</p>}
      <div className="flex flex-col empty:hidden">
        {visibleTasks.map(task => {
          const status = handoffIsBlocked(task) ? "blocked" : handoffIsActive(task) ? "live" : task.status === "done" ? "done" : "idle";
          const Icon = status === "done" ? CheckCircle2 : status === "blocked" ? AlertCircle : status === "live" ? Loader2 : Circle;
          return <div key={task.issueId} className="group flex h-7 items-center gap-2 rounded-lg px-1.5 transition-colors hover:bg-accent/50">
            <Icon aria-hidden className="chat-handoff-state size-3.5 shrink-0 motion-safe:data-[state=live]:animate-spin" data-state={status} />
            <Link to={`/issues/${task.identifier ?? task.issueId}`} className="min-w-0 flex-1 truncate text-xs text-foreground/90 hover:text-foreground">{task.identifier} {task.title}</Link>
            <span className="shrink-0 text-muted-foreground tabular-nums">{task.subtaskDoneCount}/{task.subtaskTotalCount}</span>
            {archivableIds.includes(task.issueId) && <Button size="icon-xs" variant="ghost" disabled={accept.isPending}
              title={uiText("Accept and archive")} aria-label={uiText("Accept and archive")}
              onClick={() => accept.mutate({ ids: [task.issueId], markRead: true })}><Check className="size-3.5" /></Button>}
          </div>;
        })}
      </div>
      <div className="flex flex-col gap-1 border-t border-border/30 pt-2.5">
        <h3 className="px-1.5 text-xs font-medium text-muted-foreground">{uiText("Worktrees & sources")}</h3>
        {[...worktrees.values()].slice(0, 2).map(task => {
          const content = <><GitBranch aria-hidden className="size-3.5 shrink-0" /><span className="min-w-0 truncate">{task.projectName}{task.projectName && (task.workspaceBranch ?? task.workspaceCwd) ? " · " : ""}{task.workspaceBranch ?? task.workspaceCwd ?? ""}</span></>;
          const className = "flex h-7 items-center gap-2 rounded-lg px-1.5 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground";
          return task.executionWorkspaceId
            ? <Link key={task.issueId} to={`/execution-workspaces/${task.executionWorkspaceId}`} className={className}>{content}</Link>
            : <div key={task.issueId} className={className}>{content}</div>;
        })}
        <button type="button" className="flex h-7 w-full items-center gap-2 rounded-lg px-1.5 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
          onClick={() => { workbenchToggle.current?.focus(); openWorkbench(); }}>
          <LayoutList aria-hidden className="size-3.5 shrink-0" />{uiText("View all")}{activeTasks.length > 3 && <span className="tabular-nums">({activeTasks.length})</span>}
        </button>
      </div>
      {archived.error && <p role="alert" className="text-destructive">{archived.error.message}</p>}
      {accept.error && <p role="alert" className="text-destructive">{accept.error.message}</p>}
    </aside>}
</div>);
  return <div className="agent-chat-desktop relative flex h-full min-h-0 min-w-0" data-workbench={open ? wide ? "wide" : "normal" : "closed"}
    onKeyDown={event => {
      if (floating && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing
        && !(event.target instanceof Element && event.target.closest('[role="dialog"], [role="listbox"]'))) closeFloating();
    }}>
    <div className="chat-conversation-content flex min-h-0 min-w-0 flex-1 flex-col">{children ? children(controls, { tasks, setChatActive, openWorkbench }, floatingSlot) : <><div className="chat-conversation-header">{controls}</div><div className="flex min-h-0 min-w-0 flex-1">{floatingSlot}</div></>}</div>
    <div className="chat-handoff-column min-h-0 min-w-0 overflow-hidden" inert={!open}>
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
            {archivableIds.includes(task.issueId) && <Button variant="outline" size="sm" disabled={accept.isPending} onClick={() => accept.mutate({ ids: [task.issueId], markRead: true })}>{uiText("Accept and archive")}</Button>}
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
