import { TaskSidePanel } from "@/components/task-side-panel";
import { Folder } from "lucide-react";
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
  const [messageChatId, setMessageChatId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [titleError, setTitleError] = useState<string | null>(null);
  useEffect(() => { setEditing(false); setTitleError(null); }, [agentRef, chatId]);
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
  const currentChatId = chat.data?.id ?? null;
  const onMessagePresenceChange = useCallback((hasMessages: boolean) => {
    setMessageChatId(hasMessages ? currentChatId : null);
  }, [currentChatId]);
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
    <ChatHandoffTracker
      key={chat.data?.id ?? "draft"}
      chatId={chat.data?.id}
      companyId={agent.companyId}
      userId={userId}
      details={chat.data ? (
        <TaskSidePanel
          conversationScope="topic"
          issue={chat.data}
          accountScope={userId ?? "anonymous"}
          inline
          streamlinedTabs
          fileTabsEnabled
          onUpdate={async data => {
            const updated = await issuesApi.update(chat.data!.id, data);
            client.setQueryData(chatKey, updated);
            await client.invalidateQueries({ queryKey: queryKeys.issues.detail(updated.id) });
          }}
        />
      ) : (
        <p className="p-4 text-sm text-muted-foreground">{uiText("Send your first message and delegate work to track tasks and worktrees here.")}</p>
      )}
    >
      {controls => (
        <>
          <div className="chat-conversation-header flex h-14 shrink-0 items-center gap-2 px-4">
            {chat.data && messageChatId === chat.data.id && <div className="flex min-w-0 items-center gap-2">
              <Folder className="size-4 shrink-0 text-muted-foreground" />
              {editing ? <Input autoFocus aria-label={uiText("Topic title")} defaultValue={title} onChange={event => setTitle(event.target.value)} onKeyDown={async event => {
                if (event.key === "Escape") setEditing(false);
                if (event.key === "Enter" && title.trim() && chat.data) {
                  try { const updated = await issuesApi.update(chat.data.id, { title: title.trim() }); client.setQueryData(chatKey, updated); await client.invalidateQueries({ queryKey: queryKeys.agentChats.list(selectedCompanyId, userId) }); setEditing(false); setTitleError(null); } catch (error) { setTitleError((error as Error).message); }
                }
              }} /> : <button type="button" disabled={!chat.data} aria-label={uiText("Rename topic")} onClick={() => { setTitle(chat.data?.title ?? ""); setEditing(true); }} className="truncate text-sm font-medium">{chat.data?.title ?? uiText("New topic")}</button>}
            </div>}
            {titleError && <p role="alert" className="text-sm text-destructive">{titleError}</p>}
            {controls}
          </div>
          <div className="chat-conversation-body min-h-0 flex-1">
            <TaskDetailSurface
              key={`${agent.id}:${userId}:${chat.data?.id ?? "draft"}`}
              conversation={{ agent, issue: chat.data ?? null, ensureIssue, onMessagePresenceChange }}
            />
          </div>
        </>
      )}
    </ChatHandoffTracker>
  );
}
