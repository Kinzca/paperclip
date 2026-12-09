import { TaskSidePanel } from "@/components/task-side-panel";
import { useDialogActions } from "@/context/DialogContext";
import { Folder, PanelLeftOpen, PanelLeftClose } from "lucide-react";
import { useSidebar } from "@/context/SidebarContext";
import { ChatHandoffTracker } from "@/components/ChatHandoffTracker";
import { issuesApi } from "@/api/issues";
import { Input } from "@/components/ui/input";
import { uiText, useUiLocale } from "@/i18n/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { agentChatsApi } from "@/api/agentChats";
import { agentsApi } from "@/api/agents";
import { authApi } from "@/api/auth";
import { useCompany } from "@/context/CompanyContext";
import { useAgentChatEnabled } from "@/hooks/useAgentChatEnabled";
import { recordAgentChatVisit } from "@/lib/recent-agent-chats";
import { queryKeys } from "@/lib/queryKeys";
import { useParams, useNavigate } from "@/lib/router";
import { agentRouteRef } from "@/lib/utils";
import { TaskDetailSurface } from "./IssueDetail";
import { isUuidLike, type Issue } from "@paperclipai/shared";

export function AgentChat() {
  useUiLocale();
  const { agentRef = "", chatId } = useParams<{ agentRef: string; chatId: string }>();
  const navigate = useNavigate();
  const { openNewIssue } = useDialogActions();
  const { chatSidebarOpen, toggleChatSidebar, sidebarOpen, toggleSidebar, isMobile } = useSidebar();
  const [panelSize, setPanelSize] = useState("closed");
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [titleError, setTitleError] = useState<string | null>(null);
  useEffect(() => { setEditing(false); setTitleError(null); setPanelSize("closed"); }, [agentRef, chatId]);
  const { selectedCompanyId } = useCompany();
  const { enabled, loaded } = useAgentChatEnabled();
  const client = useQueryClient();
  const agents = useQuery({
    queryKey: queryKeys.agents.list(selectedCompanyId!),
    queryFn: () => agentsApi.list(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  const session = useQuery({
    queryKey: queryKeys.auth.session,
    queryFn: () => authApi.getSession(),
  });
  const userId =
    session.data?.user?.id ?? session.data?.session?.userId ?? null;
  const rosterAgent = agents.data?.find(
    (item) => item.id === agentRef || agentRouteRef(item) === agentRef,
  );
  const historyAgent = useQuery({
    queryKey: queryKeys.agents.detail(agentRef),
    queryFn: () => agentsApi.get(agentRef, selectedCompanyId!),
    enabled: enabled && !!selectedCompanyId && agents.isSuccess && !rosterAgent && isUuidLike(agentRef),
  });
  const agent = rosterAgent ?? (historyAgent.data?.companyId === selectedCompanyId ? historyAgent.data : undefined);
  const chatKey = chatId ? ["agent-chat-thread", selectedCompanyId, userId, chatId] : queryKeys.agentChats.detail(selectedCompanyId, userId, agent?.id);
  const chat = useQuery({
    queryKey: chatKey,
    queryFn: () => chatId ? agentChatsApi.getThread(selectedCompanyId!, chatId) : agentChatsApi.get(selectedCompanyId!, agent!.id),
    enabled: enabled && !!agent && session.isFetched && (!chatId || isUuidLike(chatId)),
  });
  const creating = useRef<Promise<Issue> | null>(null);
  useEffect(() => {
    creating.current = null;
  }, [selectedCompanyId, userId, agent?.id, chatId]);
  useEffect(() => {
    if (enabled && agent && session.isSuccess && chat.isSuccess)
      recordAgentChatVisit(agent.companyId, userId, agent.id, chat.data?.id ?? null);
  }, [enabled, agent?.id, agent?.companyId, userId, session.isSuccess, chat.isSuccess, chat.data?.id]);
  const ensureIssue = useCallback(async () => {
    if (!agent || !selectedCompanyId) throw new Error("Agent not found");
    if (chat.data) return chat.data;
    const promise = (creating.current ??= agentChatsApi.ensure(
      selectedCompanyId,
      agent.id,
    ));
    try {
      const issue = await promise;
      client.setQueryData(queryKeys.issues.detail(issue.id), issue);
      client.setQueryData(chatKey, issue);
      navigate(`/chats/${encodeURIComponent(agentRouteRef(agent))}/${issue.id}`, { replace: true });
      void client.invalidateQueries({ queryKey: queryKeys.agentChats.list(selectedCompanyId, userId) });
      return issue;
    } catch (error) {
      creating.current = null;
      throw error;
    }
  }, [agent, selectedCompanyId, chat.data, client, userId, chatKey, navigate]);
  if (!loaded || agents.isPending || session.isPending || historyAgent.isFetching && !agent)
    return (
      <p className="text-sm text-muted-foreground">{uiText("Loading conversation…")}</p>
    );
  if (!enabled && !chat.data)
    return (
      <p className="text-sm text-muted-foreground">{uiText("Agent Chat is disabled. Enable it in Experimental settings. Existing history remains available through task links.")}</p>
    );
  if (agents.error || chat.error || !rosterAgent && historyAgent.error)
    return (
      <p className="text-sm text-destructive">
        {(agents.error ?? chat.error ?? historyAgent.error)?.message}
      </p>
    );
  if (!agent)
    return <p className="text-sm text-destructive">{uiText("Agent not found.")}</p>;
  if (chatId && !isUuidLike(chatId)) return <p className="text-sm text-destructive">{uiText("Conversation not found.")}</p>;
  if (chat.isPending)
    return (
      <p className="text-sm text-muted-foreground">{uiText("Loading conversation…")}</p>
    );
  if (chat.data && chat.data.conversationAgentId !== agent.id) return <p className="text-sm text-destructive">{uiText("Conversation not found.")}</p>;
  return (
    <div data-workbench={panelSize} className="agent-chat-desktop relative flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2 px-4"
      >
        {!isMobile && <button type="button" title={uiText("Toggle main sidebar")} aria-label={uiText("Toggle main sidebar")} onClick={toggleSidebar} className="rounded-lg p-2 text-muted-foreground hover:bg-accent">{sidebarOpen ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}</button>}
        {!chatSidebarOpen && <button type="button" title={uiText("Expand chat sidebar")} aria-label={uiText("Expand chat sidebar")} onClick={toggleChatSidebar} className="rounded-lg p-2 text-muted-foreground hover:bg-accent"><PanelLeftOpen className="size-4" /></button>}
        <Folder className="size-4 shrink-0 text-muted-foreground" />
        {editing ? <Input autoFocus aria-label={uiText("Topic title")} defaultValue={title} onChange={event => setTitle(event.target.value)} onKeyDown={async event => {
          if (event.key === "Escape") setEditing(false);
          if (event.key === "Enter" && title.trim() && chat.data) {
            try { const updated = await issuesApi.update(chat.data.id, { title: title.trim() }); client.setQueryData(chatKey, updated); await client.invalidateQueries({ queryKey: queryKeys.agentChats.list(selectedCompanyId, userId) }); setEditing(false); setTitleError(null); } catch (error) { setTitleError((error as Error).message); }
          }
        }} /> : <button type="button" disabled={!chat.data} aria-label={uiText("Rename topic")} onClick={() => { setTitle(chat.data?.title ?? ""); setEditing(true); }} className="truncate text-sm font-medium">{chat.data?.title ?? uiText("New topic")}</button>}
        {titleError && <p role="alert" className="text-sm text-destructive">{titleError}</p>}
      <ChatHandoffTracker key={chat.data?.id ?? "draft"} chatId={chat.data?.id} companyId={agent.companyId} userId={userId} onPanelChange={setPanelSize} onNewTask={openNewIssue} details={chat.data ? <TaskSidePanel conversationScope="topic" issue={chat.data} accountScope={userId ?? "anonymous"} inline streamlinedTabs fileTabsEnabled onUpdate={async data => { const updated = await issuesApi.update(chat.data!.id, data); client.setQueryData(chatKey, updated); await client.invalidateQueries({ queryKey: queryKeys.issues.detail(updated.id) }); }} /> : <p className="p-4 text-sm text-muted-foreground">{uiText("Send your first message and delegate work to track tasks and worktrees here.")}</p>} />
      </div>
      <div className="min-h-0 flex-1">
      <TaskDetailSurface
      key={`${agent.id}:${userId}:${chat.data?.id ?? "draft"}`}
      conversation={{ agent, issue: chat.data ?? null, ensureIssue }}
    />
      </div>
    </div>
  );
}
