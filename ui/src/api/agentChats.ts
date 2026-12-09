import type { Issue, CreateChatThread, ChatHandoffTaskSummary } from "@paperclipai/shared";
import { api } from "./client";
export const agentChatsApi = {
  createThread: (companyId: string, agentRef: string, body: CreateChatThread = {}) =>
    api.post<Issue>(`/companies/${companyId}/agent-chats/${encodeURIComponent(agentRef)}/threads`, body),
  getThread: (companyId: string, chatId: string) =>
    api.get<Issue>(`/companies/${companyId}/agent-chats/threads/${chatId}`),
  listHandoffs: (chatId: string) => api.get<ChatHandoffTaskSummary[]>(`/issues/${chatId}/handoffs`),
  list: (companyId: string) => api.get<Issue[]>(`/companies/${companyId}/agent-chats`),
  get: (companyId: string, agentRef: string) =>
    api.get<Issue | null>(
      `/companies/${companyId}/agent-chats/${encodeURIComponent(agentRef)}`,
    ),
  ensure: (companyId: string, agentRef: string) =>
    api.post<Issue>(
      `/companies/${companyId}/agent-chats/${encodeURIComponent(agentRef)}`,
      {},
    ),
};
