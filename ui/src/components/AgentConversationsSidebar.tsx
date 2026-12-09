import { useState, useRef, useEffect } from "react";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { isExecutiveProxyActive, resolveExecutiveProxyConfig, type Agent, type Issue } from "@paperclipai/shared";
import { useAgentChatNavigation } from "@/hooks/useAgentChatNavigation";
import { useLocation, useNavigate } from "@/lib/router";
import { useSidebar } from "@/context/SidebarContext";
import { useCompany } from "@/context/CompanyContext";
import { agentRouteRef, formatDate } from "@/lib/utils";
import { agentChatsApi } from "@/api/agentChats";
import { issuesApi } from "@/api/issues";
import { agentsApi } from "@/api/agents";
import { resourceMembershipState, useResourceMemberships } from "@/hooks/useResourceMemberships";
import { invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { queryKeys } from "@/lib/queryKeys";
import { uiText, useUiLocale } from "@/i18n/ui";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Plus, PanelLeftClose } from "lucide-react";

/** Company-scoped contacts and independent topics share the existing second column. */
export function AgentConversationsSidebar() {
  useUiLocale();
  const { companyId, userId, agents, chats } = useAgentChatNavigation();
  const { selectedCompany } = useCompany();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { isMobile, setSidebarOpen, toggleChatSidebar } = useSidebar();
  const { pathname } = useLocation();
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
    return <div key={thread.id} className="flex flex-col gap-1 rounded-md px-2 py-2 hover:bg-accent">
      {editingId === thread.id ? <form onSubmit={event => { event.preventDefault(); if (title.trim()) change.mutate({ thread, action: "rename" }); }} className="flex gap-1">
        <Input autoFocus aria-label={uiText("Topic title")} value={title} onChange={event => setTitle(event.target.value)} onKeyDown={event => { if (event.key === "Escape") setEditingId(null); }} />
        <Button size="sm" disabled={change.isPending || !title.trim()}>{uiText("Save")}</Button>
      </form> : <button type="button" onClick={() => selectThread(thread)} aria-current={pathname.endsWith(`/${thread.id}`) ? "page" : undefined} className="truncate text-left text-sm font-medium">{thread.title}</button>}
      <div className="flex items-center gap-1 text-xs text-muted-foreground"><time dateTime={String(thread.updatedAt)}>{formatDate(thread.updatedAt)}</time>{thread.conversationState === "active" && <span className="text-primary">{uiText("Working…")}</span>}{thread.proxyAttention && <span>{uiText("Needs attention")}</span>}</div>
      <div className="flex gap-2"><Button variant="ghost" size="sm" onClick={() => { setEditingId(thread.id); setTitle(thread.title); }}>{uiText("Rename topic")}</Button><Button variant="ghost" size="sm" disabled={change.isPending} onClick={() => change.mutate({ thread, action: thread.archivedAt ? "restore" : "archive" })}>{uiText(thread.archivedAt ? "Restore topic" : "Archive topic")}</Button></div>
    </div>;
  }
  const colleagues = allAgents.filter(agent => (!memberships.isSuccess || resourceMembershipState(memberships.data, "agent", agent.id) !== "left"));
  return <aside aria-label={uiText("Agent conversations")} className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto border-r border-border bg-background p-3">
    <div className="flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">{uiText("Chat")}</h2><Button variant="ghost" size="icon-sm" aria-label={uiText("New topic")} disabled={!selected || selected.status === "terminated" || create.isPending} onClick={() => create.mutate()}><Plus className="size-4" /></Button><Button variant="ghost" size="icon-sm" aria-label={uiText("Collapse chat sidebar")} onClick={toggleChatSidebar}><PanelLeftClose className="size-4" /></Button></div>
    <Input aria-label={uiText("Find an agent")} placeholder={uiText("Find an agent")} value={search} onChange={event => setSearch(event.target.value)} />
    {pinned && <Button variant="ghost" className="justify-start" onClick={() => selectAgent(pinned)}>{pinned.name}</Button>}
    {selected && <h3 className="text-sm font-medium">{selected.name} · {uiText("Topics")}</h3>}
    {history.some(result => result.error) && <Button variant="outline" size="sm" onClick={() => history.filter(result => result.error).forEach(result => { void result.refetch(); })}>{uiText("Retry chat history")}</Button>}
    {(chats.error || agents.error || create.error || change.error) && <p role="alert" className="text-sm text-destructive">{(chats.error ?? agents.error ?? create.error ?? change.error)?.message}</p>}
    {(agents.isPending || chats.isPending) && <p role="status" className="text-sm text-muted-foreground">{uiText("Loading chat…")}</p>}
    {(agents.error || chats.error) && <Button variant="outline" size="sm" onClick={() => { void agents.refetch(); void chats.refetch(); }}>{uiText("Try again")}</Button>}
    {threads.filter(thread => !thread.archivedAt).map(row)}
    <details><summary className="cursor-pointer text-sm">{uiText("Archived topics")}</summary>{threads.filter(thread => thread.archivedAt).map(row)}</details>
    {search.trim() ? <nav aria-label={uiText("Search results")}>{colleagues.filter(agent => `${agent.name} ${agent.title ?? ""} ${agent.role}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).map(agent => <Button key={agent.id} variant="ghost" className="w-full justify-start" onClick={() => selectAgent(agent)}>{agent.name}</Button>)}</nav> : <details className="mt-auto"><summary className="cursor-pointer text-sm">{uiText("All colleagues ({{count}})", { count: colleagues.length })}</summary>{colleagues.filter(agent => agent.id !== pinned?.id).map(agent => <Button key={agent.id} variant="ghost" className="w-full justify-start" onClick={() => selectAgent(agent)}>{agent.name}</Button>)}</details>}
  </aside>;
}
