import { useSidebar } from "@/context/SidebarContext";
import { useAppearance } from "@/context/AppearanceContext";
import { handoffIsBlocked, handoffLiveCount } from "@/lib/chatHandoffs";
import { TaskSidePanel } from "@/components/task-side-panel";
import { Folder, MessageSquareQuote, PanelLeftOpen, X } from "lucide-react";
import { ChatHandoffTracker } from "@/components/ChatHandoffTracker";
import { issuesApi } from "@/api/issues";
import { Input } from "@/components/ui/input";
import { uiText, useUiLocale } from "@/i18n/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { agentChatsApi } from "@/api/agentChats";
import { agentsApi } from "@/api/agents";
import { authApi } from "@/api/auth";
import { useCompany } from "@/context/CompanyContext";
import { useAgentChatEnabled } from "@/hooks/useAgentChatEnabled";
import { recordAgentChatVisit } from "@/lib/recent-agent-chats";
import { queryKeys } from "@/lib/queryKeys";
import { useLocation, useParams, useNavigate } from "@/lib/router";
import { CHAT_REFERENCE_TYPE, formatChatReference, readChatReference, type ChatReference } from "@/lib/chatReferences";
import { agentRouteRef } from "@/lib/utils";
import { TaskDetailSurface } from "./IssueDetail";
import { isUuidLike, type Issue } from "@paperclipai/shared";

export function AgentChat() {
  const { agentRef = "", chatId } = useParams<{ agentRef: string; chatId: string }>();
  const { search, state } = useLocation();
  const { selectedCompanyId, selectedCompany } = useCompany();
  const draft = !chatId && new URLSearchParams(search).get("new") === "1";
  const session = useQuery({
    queryKey: queryKeys.auth.session,
    queryFn: () => authApi.getSession(),
  });
  const userId = session.data?.user?.id ?? session.data?.session?.userId ?? null;
  const scope = JSON.stringify([selectedCompanyId, userId, agentRef, chatId, draft]);
  return <AgentChatWorkspace key={scope} agentRef={agentRef} chatId={chatId} draft={draft} freshChatAt={state?.freshChatAt}
    companyId={selectedCompanyId} companyPrefix={selectedCompany?.issuePrefix} userId={userId}
    sessionPending={session.isPending} sessionReady={session.isSuccess} />;
}

function AgentChatWorkspace({ agentRef, chatId, draft, freshChatAt, companyId: selectedCompanyId, companyPrefix, userId, sessionPending, sessionReady }: {
  agentRef: string;
  chatId?: string;
  draft: boolean;
  freshChatAt?: number;
  companyId: string | null;
  companyPrefix?: string;
  userId: string | null;
  sessionPending: boolean;
  sessionReady: boolean;
}) {
  useUiLocale();
  const { usesIconRail } = useAppearance();
  const { isMobile, contextualSidebarOpen, toggleSidebar } = useSidebar();
  const navigate = useNavigate();
  const [quotedThreads, setQuotedThreads] = useState<ChatReference[]>([]);
  const [overChat, setOverChat] = useState(false);
  const dragDepth = useRef(0);

  const [messageChatId, setMessageChatId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const titleEditFinished = useRef(false);
  const [titleError, setTitleError] = useState<string | null>(null);
  const { enabled, loaded } = useAgentChatEnabled();
  const client = useQueryClient();
  const agents = useQuery({
    queryKey: queryKeys.agents.list(selectedCompanyId!),
    queryFn: () => agentsApi.list(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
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
    queryKey: draft ? ["agent-chat-draft", selectedCompanyId, userId, agent?.id] : chatKey,
    queryFn: () => chatId ? agentChatsApi.getThread(selectedCompanyId!, chatId) : agentChatsApi.get(selectedCompanyId!, agent!.id),
    enabled: !draft && enabled && !!agent && !sessionPending && (!chatId || isUuidLike(chatId)),
  });
  const currentChatId = chat.data?.id ?? null;
  const onMessagePresenceChange = useCallback((hasMessages: boolean) => {
    setMessageChatId(hasMessages ? currentChatId : null);
  }, [currentChatId]);
  const creating = useRef<Promise<Issue> | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (enabled && agent && sessionReady && chat.isSuccess)
      recordAgentChatVisit(agent.companyId, userId, agent.id, chat.data?.id ?? null);
  }, [enabled, agent?.id, agent?.companyId, userId, sessionReady, chat.isSuccess, chat.data?.id]);
  async function ensureIssue(body?: string) {
    if (!agent || !selectedCompanyId) throw new Error("Agent not found");
    if (chat.data) return chat.data;
    if (!body?.trim()) throw new Error(uiText("Send a message before attaching files."));
    const title = body.trim().replace(/\s+/g, " ").slice(0, 80).trim();
    creating.current ??= agentChatsApi.createThread(selectedCompanyId, agent.id, { title }).then(issue => {
      client.setQueryData(queryKeys.issues.detail(issue.id), issue);
      client.setQueryData<string[]>(queryKeys.agentChats.pending(selectedCompanyId, userId),
        current => [...(current ?? []), issue.id]);
      return issue;
    }, error => {
      creating.current = null;
      throw error;
    });
    return creating.current;
  }
  async function prepareMessage(body: string) {
    if (!quotedThreads.length) return body;
    const references = await Promise.all(quotedThreads.map(async ref => {
      const comments = await issuesApi.listComments(ref.threadId, { order: "desc", limit: 1 }).catch(() => []);
      return formatChatReference(ref, comments[0]?.body);
    }));
    return [...references, body].join("\n\n");
  }
  async function onMessageSent() {
    const sent = new Set(quotedThreads.map(ref => ref.threadId));
    setQuotedThreads(current => current.filter(ref => !sent.has(ref.threadId)));
    if (chat.data || !creating.current || !agent || !selectedCompanyId) return;
    const issue = await creating.current;
    const listKey = queryKeys.agentChats.list(selectedCompanyId, userId);
    const pendingKey = queryKeys.agentChats.pending(selectedCompanyId, userId);
    const detailKey = queryKeys.issues.detail(issue.id);
    const latestIssue = client.getQueryData<Issue>(detailKey) ?? issue;
    client.setQueryData(detailKey, latestIssue);
    client.setQueryData(["agent-chat-thread", selectedCompanyId, userId, issue.id], latestIssue);
    void client.invalidateQueries({ queryKey: queryKeys.agentChats.detail(selectedCompanyId, userId, agent.id) });
    client.setQueryData<string[]>(pendingKey, current => current?.filter(id => id !== issue.id));
    void client.invalidateQueries({ queryKey: listKey });
    if (mounted.current) navigate(`/chats/${encodeURIComponent(agentRouteRef(agent))}/${issue.id}`, { replace: true, state: { freshChatAt: Date.now() } });
  }
  async function finishTitleEdit(value: string | null) {
    if (titleEditFinished.current) return;
    titleEditFinished.current = true;
    setEditing(false);
    const title = value?.trim();
    if (!chat.data || !title || title === chat.data.title) return;
    try {
      const updated = await issuesApi.update(chat.data.id, { title });
      client.setQueryData(chatKey, updated);
      await client.invalidateQueries({ queryKey: queryKeys.agentChats.list(selectedCompanyId, userId) });
    } catch (error) {
      setTitleError((error as Error).message);
    }
  }
  function acceptsReference(event: DragEvent) {
    return event.dataTransfer.types.includes(CHAT_REFERENCE_TYPE);
  }
  function dropReference(event: DragEvent) {
    if (!acceptsReference(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = 0;
    setOverChat(false);
    const reference = readChatReference(event.dataTransfer.getData(CHAT_REFERENCE_TYPE), companyPrefix);
    if (!reference || reference.threadId === currentChatId) return;
    setQuotedThreads(current => current.some(item => item.threadId === reference.threadId) ? current : [...current, reference]);
  }
  if (!loaded || agents.isPending || sessionPending || historyAgent.isFetching && !agent)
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
  if (!draft && chat.isPending)
    return (
      <p className="text-sm text-muted-foreground">{uiText("Loading conversation…")}</p>
    );
  if (chat.data && chat.data.conversationAgentId !== agent.id) return <p className="text-sm text-destructive">{uiText("Conversation not found.")}</p>;
  return (
    <ChatHandoffTracker
      freshChatAt={freshChatAt}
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
      {(controls, tracker, floatingSlot) => (
        <>
          <div className="chat-conversation-header flex h-14 w-full shrink-0 items-center gap-2 px-4">
            {usesIconRail && !isMobile && !contextualSidebarOpen && <button type="button" className="contextual-sidebar-toggle" aria-label={uiText("Expand contextual drawer")} title={uiText("Expand contextual drawer")} onClick={toggleSidebar}><PanelLeftOpen className="size-4" /></button>}
            {chat.data && messageChatId === chat.data.id && <div className="flex min-w-0 items-center gap-2">
              <Folder className="size-4 shrink-0 text-muted-foreground" />
              {editing ? <Input autoFocus aria-label={uiText("Topic title")} defaultValue={chat.data.title}
                onBlur={event => { void finishTitleEdit(event.currentTarget.value); }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Escape" || event.key === "Enter") {
                    event.preventDefault();
                    void finishTitleEdit(event.key === "Escape" ? null : event.currentTarget.value);
                  }
                }} /> : <button type="button" aria-label={uiText("Rename topic")} onClick={() => {
                  titleEditFinished.current = false;
                  setTitleError(null);
                  setEditing(true);
                }} className="truncate text-sm font-medium">{chat.data.title}</button>}
            </div>}
            {titleError && <p role="alert" className="text-sm text-destructive">{titleError}</p>}
            {controls}
          </div>
          <div className="flex min-h-0 min-w-0 flex-1">
          <div
            className="chat-conversation-body relative min-h-0 min-w-0 flex-1"
            onDragEnterCapture={event => {
              if (!acceptsReference(event)) return;
              event.preventDefault();
              dragDepth.current += 1;
              setOverChat(true);
            }}
            onDragOverCapture={event => {
              if (!acceptsReference(event)) return;
              event.preventDefault();
              event.stopPropagation();
              event.dataTransfer.dropEffect = "copy";
            }}
            onDragLeaveCapture={event => {
              if (!acceptsReference(event)) return;
              dragDepth.current = Math.max(0, dragDepth.current - 1);
              if (!dragDepth.current) setOverChat(false);
            }}
            onDropCapture={dropReference}
          >
            {overChat && <div className="pointer-events-none absolute inset-2 z-30 flex items-end justify-center rounded-xl border-2 border-dashed border-primary bg-primary/5 p-4">
              <span className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">{uiText("Drop to quote conversation")}</span>
            </div>}
            <TaskDetailSurface
              key={`${agent.id}:${userId}:${chat.data?.id ?? "draft"}`}
              conversation={{
                agent, issue: chat.data ?? null, ensureIssue, onMessagePresenceChange,
                prepareMessage, onMessageSent,
                companionHandoffs: tracker ? {
                  live: tracker.tasks.reduce((count, task) => count + handoffLiveCount(task), 0),
                  blocked: tracker.tasks.some(handoffIsBlocked),
                  allDone: tracker.tasks.every(task => task.status === "done"),
                  openWorkbench: tracker.openWorkbench,
                  setChatActive: tracker.setChatActive,
                } : undefined,
                composerReferences: quotedThreads.length > 0 && (
                  <div className="mx-4 flex flex-wrap gap-2 pb-2">
                    {quotedThreads.map(ref => (
                      <div key={ref.threadId} className="flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-border bg-card px-2 py-1">
                        <MessageSquareQuote className="size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium" title={ref.title}>{ref.title}</p>
                          <p className="truncate text-xs text-muted-foreground">{uiText("Referenced chat")}{ref.identifier && ` · ${ref.identifier}`}</p>
                        </div>
                        <button type="button" className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground" aria-label={uiText("Remove quoted conversation")} onClick={() => setQuotedThreads(current => current.filter(item => item.threadId !== ref.threadId))}>
                          <X className="size-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                ),
              }}
            />
          </div>
          {floatingSlot}
          </div>
        </>
      )}
    </ChatHandoffTracker>
  );
}
