import { useAppearance } from "@/context/AppearanceContext";
import { useState, useRef, useEffect } from "react";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { isExecutiveProxyActive, resolveExecutiveProxyConfig, type Agent, type Issue } from "@paperclipai/shared";
import { useAgentChatNavigation } from "@/hooks/useAgentChatNavigation";
import { useLocation, useNavigate } from "@/lib/router";
import { useSidebar } from "@/context/SidebarContext";
import { useCompany } from "@/context/CompanyContext";
import { agentRouteRef } from "@/lib/utils";
import { agentChatsApi } from "@/api/agentChats";
import { issuesApi } from "@/api/issues";
import { agentsApi } from "@/api/agents";
import { resourceMembershipState, useResourceMemberships } from "@/hooks/useResourceMemberships";
import { invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { queryKeys } from "@/lib/queryKeys";
import { uiText, useUiLocale } from "@/i18n/ui";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { SquarePen, ChevronLeft, ChevronDown, Search, ListFilter, Pencil, Archive, ArchiveRestore, Folder } from "lucide-react";

/** Company-scoped contacts and independent topics share the existing second column. */
export function AgentConversationsSidebar() {
  useUiLocale();
  const { companyId, userId, agents, chats } = useAgentChatNavigation();
  const { selectedCompany } = useCompany();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { usesIconRail } = useAppearance();
  const { isMobile, setSidebarOpen, toggleChatSidebar } = useSidebar();
  const { pathname } = useLocation();
  const [agentMenu, setAgentMenu] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [topicSearch, setTopicSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const memberships = useResourceMemberships(companyId);
  const roster = agents.data ?? [];
  const missingIds = agents.isSuccess ? [...new Set((chats.data ?? []).flatMap(chat => chat.conversationAgentId && !roster.some(agent => agent.id === chat.conversationAgentId) ? [chat.conversationAgentId] : []))] : [];
  const history = useQueries({ queries: missingIds.map(id => ({ queryKey: queryKeys.agents.detail(id), queryFn: () => agentsApi.get(id, companyId!) })) });
  const allAgents = [...roster, ...history.flatMap(result => result.data?.companyId === companyId ? [result.data] : [])];
  const activeRef = pathname.split("/chats/")[1]?.split("/")[0] ?? "";
  const active = allAgents.find(agent => agent.id === activeRef || encodeURIComponent(agentRouteRef(agent)) === activeRef);
  const governance = selectedCompany?.interactionResolverGovernance;
  const proxy = roster.find(agent => agent.id === resolveExecutiveProxyConfig(governance).proxyAgentId);
  const pinned = isExecutiveProxyActive(governance, proxy) ? proxy : undefined;
  const selected = active ?? pinned;
  const scope = `${companyId}:${userId}:${selected?.id}`;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  useEffect(() => { currentScope.current = scope; return () => { currentScope.current = ""; }; }, [scope]);
  const threads = (chats.data ?? []).filter(chat => chat.conversationAgentId === selected?.id);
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
  const create = useMutation({ mutationFn: async () => ({ thread: await agentChatsApi.createThread(companyId!, selected!.id, {}), scope, companyId, userId }), onSuccess: async ({ thread, scope: requestScope, companyId: requestCompanyId, userId: requestUserId }) => { await client.invalidateQueries({ queryKey: queryKeys.agentChats.list(requestCompanyId, requestUserId) }); if (currentScope.current === requestScope) selectThread(thread); } });
  const change = useMutation({ mutationFn: async ({ thread, action }: { thread: Issue; action: "rename" | "archive" | "restore" }) => {
    const requestScope = scope;
    if (action === "rename") await issuesApi.update(thread.id, { title: title.trim() });
    else if (action === "archive") await issuesApi.archiveFromInbox(thread.id);
    else await issuesApi.unarchiveFromInbox(thread.id);
    return requestScope;
  }, onSuccess: async (requestScope, { thread }) => { if (currentScope.current === requestScope) setEditingId(null); await refresh(); await Promise.all([client.invalidateQueries({ queryKey: ["agent-chat-thread", companyId, userId] }), client.invalidateQueries({ queryKey: ["agent-chat", companyId, userId] }), client.invalidateQueries({ queryKey: queryKeys.issues.detail(thread.id) }), invalidateInboxIssueQueries(client, thread.companyId ?? companyId!), client.invalidateQueries({ queryKey: ["archived-chats", companyId] })]); } });
  function row(thread: Issue) {
    return <div key={thread.id} className={`group relative flex min-w-0 items-center gap-1 rounded-lg px-3 py-2 hover:bg-accent/50 ${pathname.endsWith("/" + thread.id) ? "bg-accent/70" : ""}`}>
      {editingId === thread.id ? <form onSubmit={event => { event.preventDefault(); if (title.trim()) change.mutate({ thread, action: "rename" }); }} className="flex gap-1">
        <Input autoFocus aria-label={uiText("Topic title")} value={title} onChange={event => setTitle(event.target.value)} onKeyDown={event => { if (event.key === "Escape") setEditingId(null); }} />
        <Button size="sm" disabled={change.isPending || !title.trim()}>{uiText("Save")}</Button>
      </form> : <button type="button" onClick={() => selectThread(thread)} aria-current={pathname.endsWith(`/${thread.id}`) ? "page" : undefined} className="min-w-0 flex-1 truncate text-left text-sm">{thread.title}</button>}
      {thread.conversationState === "active" && <span className="size-1.5 shrink-0 rounded-full bg-primary motion-safe:animate-pulse" aria-label={uiText("Working…")} />}
      <div className="flex shrink-0 gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100">
        <Button variant="ghost" size="icon-xs" aria-label={uiText("Rename topic")} title={uiText("Rename topic")} onClick={() => { setEditingId(thread.id); setTitle(thread.title); }}><Pencil className="size-3" /></Button>
        <Button variant="ghost" size="icon-xs" aria-label={uiText(thread.archivedAt ? "Restore topic" : "Archive topic")} title={uiText(thread.archivedAt ? "Restore topic" : "Archive topic")} disabled={change.isPending} onClick={() => change.mutate({ thread, action: thread.archivedAt ? "restore" : "archive" })}>{thread.archivedAt ? <ArchiveRestore className="size-3" /> : <Archive className="size-3" />}</Button>
      </div>
    </div>;
  }
  const colleagues = allAgents.filter(agent => (!memberships.isSuccess || resourceMembershipState(memberships.data, "agent", agent.id) !== "left"));
  const visibleThreads = threads.filter(thread => (showArchived || !thread.archivedAt) && thread.title.toLocaleLowerCase().includes(topicSearch.toLocaleLowerCase())).sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  const projectIds = [...new Set(visibleThreads.flatMap(thread => thread.projectId ? [thread.projectId] : []))];
  return <aside aria-label={uiText("Agent conversations")} className="flex h-full min-h-0 flex-col gap-4 bg-sidebar p-3">
    <div className="relative flex items-center gap-1">
      <Button variant="ghost" className="min-w-0 flex-1 justify-start gap-1 px-2" aria-expanded={agentMenu} onClick={() => setAgentMenu(value => !value)}>{selected?.name ?? uiText("Chat")}<ChevronDown className="size-3.5 shrink-0" /></Button>
      <Button variant="ghost" size="icon-xs" aria-label={uiText("Show archived topics")} aria-pressed={showArchived} title={uiText("Show archived topics")} onClick={() => setShowArchived(value => !value)}><ListFilter className="size-4" /></Button>
      <Button variant="ghost" size="icon-xs" aria-label={uiText("Search topics")} title={uiText("Search topics")} aria-expanded={searchOpen} onClick={() => setSearchOpen(value => !value)}><Search className="size-4" /></Button>
      {!usesIconRail && !isMobile && <Button variant="ghost" size="icon-xs" aria-label={uiText("Collapse chat sidebar")} title={uiText("Collapse chat sidebar")} onClick={toggleChatSidebar}><ChevronLeft className="size-4" /></Button>}
      {agentMenu && <div className="absolute inset-x-0 top-full z-30 flex max-h-80 flex-col gap-2 overflow-y-auto rounded-xl border border-border bg-popover p-2 shadow-lg" onKeyDown={event => { if (event.key === "Escape") setAgentMenu(false); }}>
        <Input autoFocus aria-label={uiText("Find an agent")} placeholder={uiText("Find an agent")} value={search} onChange={event => setSearch(event.target.value)} />
        <nav aria-label={uiText("Search results")}>{colleagues.filter(agent => `${agent.name} ${agent.title ?? ""} ${agent.role}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).map(agent => <Button key={agent.id} variant="ghost" className="w-full justify-start" onClick={() => { selectAgent(agent); setAgentMenu(false); }}>{agent.name}</Button>)}</nav>
      </div>}
    </div>
    {searchOpen && <Input autoFocus aria-label={uiText("Search topics")} placeholder={uiText("Search topics")} value={topicSearch} onChange={event => setTopicSearch(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { setSearchOpen(false); setTopicSearch(""); } }} />}
    <Button variant="ghost" className="justify-start gap-2 px-2" aria-label={uiText("New topic")} disabled={!selected || selected.status === "terminated" || create.isPending} onClick={() => create.mutate()}><SquarePen className="size-4" />{uiText("New chat")}</Button>
    {history.some(result => result.error) && <Button variant="outline" size="sm" onClick={() => history.filter(result => result.error).forEach(result => { void result.refetch(); })}>{uiText("Retry chat history")}</Button>}
    {(chats.error || agents.error || create.error || change.error) && <p role="alert" className="text-sm text-destructive">{(chats.error ?? agents.error ?? create.error ?? change.error)?.message}</p>}
    {(agents.isPending || chats.isPending) && <p role="status" className="text-sm text-muted-foreground">{uiText("Loading chat…")}</p>}
    {(agents.error || chats.error) && <Button variant="outline" size="sm" onClick={() => { void agents.refetch(); void chats.refetch(); }}>{uiText("Try again")}</Button>}
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto">
      {projectIds.length > 0 && <section><h3 className="px-2 pb-2 text-xs text-muted-foreground">{uiText("Projects")}</h3>{projectIds.map(id => <details key={id} open><summary className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-accent/50"><Folder className="size-4" />{threads.find(thread => thread.projectId === id)?.project?.name ?? uiText("Project")}</summary>{visibleThreads.filter(thread => thread.projectId === id).map(row)}</details>)}</section>}
      <section><h3 className="px-2 pb-2 text-xs text-muted-foreground">{uiText("Recent")}</h3>{visibleThreads.filter(thread => !thread.projectId).map(row)}</section>
    </div>
  </aside>;
}
