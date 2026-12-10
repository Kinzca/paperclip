import { useState, useRef, useEffect } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { isExecutiveProxyActive, resolveExecutiveProxyConfig, type Agent, type Issue } from "@paperclipai/shared";
import { useAgentChatNavigation } from "@/hooks/useAgentChatNavigation";
import { useLocation, useNavigate } from "@/lib/router";
import { useSidebar } from "@/context/SidebarContext";
import { useCompany } from "@/context/CompanyContext";
import { agentRouteRef } from "@/lib/utils";
import { CHAT_REFERENCE_TYPE, chatReferenceHref, type ChatReference } from "@/lib/chatReferences";
import { readPinnedThreads, writePinnedThreads } from "@/lib/chatPinnedThreads";
import { issuesApi } from "@/api/issues";
import { agentsApi } from "@/api/agents";
import { resourceMembershipState, useResourceMemberships } from "@/hooks/useResourceMemberships";
import { invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { queryKeys } from "@/lib/queryKeys";
import { uiText, useUiLocale } from "@/i18n/ui";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { SquarePen, ChevronLeft, ChevronDown, Search, Pin, PinOff, Archive, ArchiveRestore } from "lucide-react";

/** Company-scoped contacts and independent topics share the existing second column. */
export function AgentConversationsSidebar() {
  useUiLocale();
  const { companyId, userId, agents, chats } = useAgentChatNavigation();
  const { selectedCompany } = useCompany();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { isMobile, setSidebarOpen, toggleChatSidebar } = useSidebar();
  const { pathname, search: routeSearch } = useLocation();
  const [agentMenu, setAgentMenu] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [topicSearch, setTopicSearch] = useState("");
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const memberships = useResourceMemberships(companyId);
  const roster = agents.data ?? [];
  const missingIds = agents.isSuccess ? [...new Set((chats.data ?? []).flatMap(chat => chat.conversationAgentId && !roster.some(agent => agent.id === chat.conversationAgentId) ? [chat.conversationAgentId] : []))] : [];
  const history = useQueries({ queries: missingIds.map(id => ({ queryKey: queryKeys.agents.detail(id), queryFn: () => agentsApi.get(id, companyId!) })) });
  const allAgents = [...roster, ...history.flatMap(result => result.data?.companyId === companyId ? [result.data] : [])];
  const [activeRef, routeThreadId] = (pathname.split("/chats/")[1] ?? "").split("/");
  const activeThreadId = new URLSearchParams(routeSearch).get("new") === "1" ? undefined : routeThreadId;
  const active = allAgents.find(agent => agent.id === activeRef || encodeURIComponent(agentRouteRef(agent)) === activeRef);
  const governance = selectedCompany?.interactionResolverGovernance;
  const proxy = roster.find(agent => agent.id === resolveExecutiveProxyConfig(governance).proxyAgentId);
  const pinned = isExecutiveProxyActive(governance, proxy) ? proxy : undefined;
  const selected = active ?? pinned;
  const scope = `${companyId}:${userId}:${selected?.id}`;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  useEffect(() => { currentScope.current = scope; return () => { currentScope.current = ""; }; }, [scope]);
  const pinKey = `paperclip.chat.pinned-threads.v1:${companyId}:${userId}`;
  const [pinState, setPinState] = useState(() => ({ key: pinKey, ids: readPinnedThreads(pinKey) }));
  const pinnedIds = pinState.key === pinKey ? pinState.ids : readPinnedThreads(pinKey);
  function togglePin(threadId: string) {
    const ids = new Set(pinnedIds);
    if (ids.has(threadId)) ids.delete(threadId);
    else ids.add(threadId);
    writePinnedThreads(pinKey, ids);
    setPinState({ key: pinKey, ids });
  }
  const { data: pendingIds } = useQuery<string[]>({
    queryKey: queryKeys.agentChats.pending(companyId, userId),
    enabled: false,
  });
  const threads = (chats.data ?? []).filter(chat => chat.conversationAgentId === selected?.id && !pendingIds?.includes(chat.id));
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.agentChats.list(companyId, userId) });
  function selectAgent(agent: Agent) {
    navigate(`/chats/${encodeURIComponent(agentRouteRef(agent))}`);
    if (isMobile) setSidebarOpen(false);
  }
  function selectThread(thread: Issue) {
    if (!selected) return;
    navigate(`/chats/${encodeURIComponent(agentRouteRef(selected))}/${thread.id}`);
    if (isMobile) setSidebarOpen(false);
  }
  function newChat() {
    if (!selected) return;
    navigate(`/chats/${encodeURIComponent(agentRouteRef(selected))}?new=1`);
    if (isMobile) setSidebarOpen(false);
  }
  const change = useMutation({ mutationFn: async ({ thread, action }: { thread: Issue; action: "rename" | "archive" | "restore" }) => {
    const requestScope = scope;
    if (action === "rename") await issuesApi.update(thread.id, { title: title.trim() });
    else if (action === "archive") await issuesApi.archiveFromInbox(thread.id);
    else await issuesApi.unarchiveFromInbox(thread.id);
    return requestScope;
  }, onSuccess: async (requestScope, { thread }) => { if (currentScope.current === requestScope) setEditingId(null); await refresh(); await Promise.all([client.invalidateQueries({ queryKey: ["agent-chat-thread", companyId, userId] }), client.invalidateQueries({ queryKey: ["agent-chat", companyId, userId] }), client.invalidateQueries({ queryKey: queryKeys.issues.detail(thread.id) }), invalidateInboxIssueQueries(client, thread.companyId ?? companyId!), client.invalidateQueries({ queryKey: ["archived-chats", companyId] })]); } });
  function row(thread: Issue) {
    const isPinned = !thread.archivedAt && pinnedIds.has(thread.id);
    const isActive = activeThreadId === thread.id;
    return <div key={thread.id} draggable={editingId !== thread.id} onDragStart={event => {
      if (!selected || editingId === thread.id) return;
      const agentRef = agentRouteRef(selected);
      const href = chatReferenceHref(agentRef, thread.id, selectedCompany?.issuePrefix);
      const reference: ChatReference = { threadId: thread.id, title: thread.title, identifier: thread.identifier ?? null, agentRef, href };
      event.dataTransfer.setData(CHAT_REFERENCE_TYPE, JSON.stringify(reference));
      event.dataTransfer.setData("text/plain", `${thread.title} · ${href}`);
      event.dataTransfer.effectAllowed = "copy";
    }} className={`group relative flex min-w-0 items-center gap-1 rounded-lg px-3 py-2 hover:bg-accent/50 ${isActive ? "bg-accent/70" : ""} ${editingId === thread.id ? "" : "cursor-grab active:cursor-grabbing"}`}>
      {editingId === thread.id ? <form onSubmit={event => { event.preventDefault(); if (title.trim()) change.mutate({ thread, action: "rename" }); }} className="flex gap-1">
        <Input autoFocus aria-label={uiText("Topic title")} value={title} onChange={event => setTitle(event.target.value)} onKeyDown={event => { if (event.key === "Escape") setEditingId(null); }} />
        <Button size="sm" disabled={change.isPending || !title.trim()}>{uiText("Save")}</Button>
      </form> : <button type="button" onClick={event => { if (!isActive && event.detail < 2) selectThread(thread); }} onDoubleClick={() => { setEditingId(thread.id); setTitle(thread.title); }} title={uiText("Double-click to rename")} aria-current={isActive ? "page" : undefined} className="min-w-0 flex-1 truncate text-left text-sm">{thread.title}</button>}
      {isPinned && <Pin className="size-3 shrink-0 text-muted-foreground" aria-label={uiText("Pinned topic")} />}
      {thread.project?.name && editingId !== thread.id && <span className="min-w-0 truncate text-xs text-muted-foreground" title={thread.project.name}>{thread.project.name}</span>}
      {thread.conversationState === "active" && <span className="size-1.5 shrink-0 rounded-full bg-primary motion-safe:animate-pulse" aria-label={uiText("Working…")} />}
      <div className="flex shrink-0 gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100">
        {!thread.archivedAt && <Button variant="ghost" size="icon-xs" aria-label={uiText(isPinned ? "Unpin topic" : "Pin topic")} title={uiText(isPinned ? "Unpin topic" : "Pin topic")} onClick={() => togglePin(thread.id)}>{isPinned ? <PinOff className="size-3" /> : <Pin className="size-3" />}</Button>}
        <Button variant="ghost" size="icon-xs" aria-label={uiText(thread.archivedAt ? "Restore topic" : "Archive topic")} title={uiText(thread.archivedAt ? "Restore topic" : "Archive topic")} disabled={change.isPending} onClick={() => change.mutate({ thread, action: thread.archivedAt ? "restore" : "archive" })}>{thread.archivedAt ? <ArchiveRestore className="size-3" /> : <Archive className="size-3" />}</Button>
      </div>
    </div>;
  }
  const colleagues = allAgents.filter(agent => (!memberships.isSuccess || resourceMembershipState(memberships.data, "agent", agent.id) !== "left"));
  const searchTerm = topicSearch.trim().toLocaleLowerCase();
  const matchingThreads = threads.filter(thread => thread.title.toLocaleLowerCase().includes(searchTerm))
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  const activeThreads = matchingThreads.filter(thread => !thread.archivedAt)
    .sort((a, b) => Number(pinnedIds.has(b.id)) - Number(pinnedIds.has(a.id)));
  const archivedThreads = matchingThreads.filter(thread => Boolean(thread.archivedAt));
  const openArchives = Boolean(searchTerm) || archivedThreads.some(thread => thread.id === activeThreadId);
  return <aside aria-label={uiText("Agent conversations")} className="flex h-full min-h-0 flex-col gap-4 p-3">
    <div className="relative flex items-center gap-1">
      <Button variant="ghost" className="min-w-0 flex-1 justify-start gap-1 px-2" aria-expanded={agentMenu} onClick={() => setAgentMenu(value => !value)}>{selected?.name ?? uiText("Chat")}<ChevronDown className="size-3.5 shrink-0" /></Button>
      <Button variant="ghost" size="icon-xs" aria-label={uiText("Search topics")} title={uiText("Search topics")} aria-expanded={searchOpen} onClick={() => setSearchOpen(value => !value)}><Search className="size-4" /></Button>
      {!isMobile && <Button variant="ghost" size="icon-xs" aria-label={uiText("Collapse chat sidebar")} title={uiText("Collapse chat sidebar")} onClick={toggleChatSidebar}><ChevronLeft className="size-4" /></Button>}
      {agentMenu && <div className="absolute inset-x-0 top-full z-30 flex max-h-80 flex-col gap-2 overflow-y-auto rounded-xl border border-border bg-popover p-2 shadow-lg" onKeyDown={event => { if (event.key === "Escape") setAgentMenu(false); }}>
        <Input autoFocus aria-label={uiText("Find an agent")} placeholder={uiText("Find an agent")} value={search} onChange={event => setSearch(event.target.value)} />
        <nav aria-label={uiText("Search results")}>{colleagues.filter(agent => `${agent.name} ${agent.title ?? ""} ${agent.role}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).map(agent => <Button key={agent.id} variant="ghost" className="w-full justify-start" onClick={() => { selectAgent(agent); setAgentMenu(false); }}>{agent.name}</Button>)}</nav>
      </div>}
    </div>
    {searchOpen && <Input autoFocus aria-label={uiText("Search topics")} placeholder={uiText("Search topics")} value={topicSearch} onChange={event => setTopicSearch(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { setSearchOpen(false); setTopicSearch(""); } }} />}
    <Button variant="ghost" className="justify-start gap-2 px-2" aria-label={uiText("New topic")} disabled={!selected || selected.status === "terminated"} onClick={newChat}><SquarePen className="size-4" />{uiText("New chat")}</Button>
    {history.some(result => result.error) && <Button variant="outline" size="sm" onClick={() => history.filter(result => result.error).forEach(result => { void result.refetch(); })}>{uiText("Retry chat history")}</Button>}
    {(chats.error || agents.error || change.error) && <p role="alert" className="text-sm text-destructive">{(chats.error ?? agents.error ?? change.error)?.message}</p>}
    {(agents.isPending || chats.isPending) && <p role="status" className="text-sm text-muted-foreground">{uiText("Loading chat…")}</p>}
    {(agents.error || chats.error) && <Button variant="outline" size="sm" onClick={() => { void agents.refetch(); void chats.refetch(); }}>{uiText("Try again")}</Button>}
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto">
      <section><h3 className="px-2 pb-2 text-xs text-muted-foreground">{uiText("Recent")}</h3>{activeThreads.map(row)}</section>
      {archivedThreads.length > 0 && <details key={scope} open={openArchives}>
        <summary className="cursor-pointer rounded-lg px-2 py-2 text-sm text-muted-foreground hover:bg-accent/50">{uiText("Archived ({{count}})", { count: archivedThreads.length })}</summary>
        {archivedThreads.map(row)}
      </details>}
    </div>
  </aside>;
}
