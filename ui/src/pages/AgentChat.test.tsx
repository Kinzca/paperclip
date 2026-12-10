// @vitest-environment jsdom
import { act, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentChat } from "./AgentChat";
const state = vi.hoisted(() => ({ chatId: undefined as string | undefined, get: vi.fn(), thread: vi.fn(), ensure: vi.fn(), navigate: vi.fn(), hasMessages: false }));
const agentId = "22222222-2222-4222-8222-222222222222";
const chatId = "11111111-1111-4111-8111-111111111111";
vi.mock("@/components/task-side-panel", () => ({ TaskSidePanel: () => null }));
vi.mock("@/context/DialogContext", () => ({ useDialogActions: () => ({ openNewIssue: vi.fn() }) }));
vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: "company" }) }));
vi.mock("@/hooks/useAgentChatEnabled", () => ({ useAgentChatEnabled: () => ({ enabled: true, loaded: true }) }));
vi.mock("@/lib/router", () => ({ useParams: () => ({ agentRef: "alice", chatId: state.chatId }), useNavigate: () => state.navigate }));
vi.mock("@/api/agents", () => ({ agentsApi: { list: async () => [{ id: "22222222-2222-4222-8222-222222222222", companyId: "company", name: "Alice", urlKey: "alice" }] } }));
vi.mock("@/api/auth", () => ({ authApi: { getSession: async () => ({ user: { id: "user" } }) } }));
vi.mock("@/api/agentChats", () => ({ agentChatsApi: { get: state.get, getThread: state.thread, ensure: state.ensure } }));
vi.mock("@/components/ChatHandoffTracker", () => ({ ChatHandoffTracker: ({ chatId, children }: { chatId?: string; children: (controls: ReactNode) => ReactNode }) => children(<div data-tracker={chatId ?? "draft"} />) }));
vi.mock("./IssueDetail", () => ({
  TaskDetailSurface: ({ conversation }: { conversation: { issue: { id: string } | null; ensureIssue: () => Promise<unknown>; onMessagePresenceChange: (present: boolean) => void } }) => {
    useEffect(() => conversation.onMessagePresenceChange(state.hasMessages), [conversation.onMessagePresenceChange]);
    return <button data-chat={conversation.issue?.id ?? "draft"} onClick={() => void conversation.ensureIssue()}>Send</button>;
  },
}));
let root: Root; let host: HTMLDivElement; let client: QueryClient;
async function render() { await act(async () => root.render(<QueryClientProvider client={client}><AgentChat /></QueryClientProvider>)); await vi.waitFor(() => expect(host.querySelector("[data-chat]") ?? host.textContent?.includes("not found")).toBeTruthy()); }
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); localStorage.clear(); vi.clearAllMocks(); state.chatId = undefined; state.hasMessages = false; state.get.mockResolvedValue(null); state.thread.mockResolvedValue({ id: chatId, title: "Topic", conversationAgentId: agentId }); state.ensure.mockResolvedValue({ id: chatId, title: "Topic", conversationAgentId: agentId }); client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); vi.unstubAllGlobals(); });
it("keeps the old agent deep link as an unsaved draft until first send", async () => { await render(); expect(host.querySelector('[data-chat="draft"]')).not.toBeNull(); expect(state.ensure).not.toHaveBeenCalled(); expect(state.thread).not.toHaveBeenCalled(); await act(async () => host.querySelector<HTMLButtonElement>("[data-chat]")!.click()); expect(state.ensure).toHaveBeenCalledWith("company", agentId); expect(state.navigate).toHaveBeenCalledWith(`/chats/alice/${chatId}`, { replace: true }); });
it("resolves an explicit topic without invoking the legacy resolver", async () => { state.chatId = chatId; await render(); expect(state.thread).toHaveBeenCalledWith("company", chatId); expect(state.get).not.toHaveBeenCalled(); expect(host.querySelector(`[data-chat="${chatId}"]`)).not.toBeNull(); });
it("rejects fake topic IDs before any thread request", async () => { state.chatId = "chat:alice"; await render(); expect(state.thread).not.toHaveBeenCalled(); expect(state.get).not.toHaveBeenCalled(); expect(host.textContent).toContain("Conversation not found."); });

it("keeps the draft header free of placeholder titles and sidebar controls", async () => {
  await render();
  expect(host.textContent).not.toContain("New topic");
  expect(host.querySelector('[aria-label*="sidebar"]')).toBeNull();
  expect(host.querySelector('[data-tracker="draft"]')).not.toBeNull();
});

it.each([false, true])("shows the editable topic title only when history exists (%s)", async hasMessages => {
  state.chatId = chatId;
  state.hasMessages = hasMessages;
  await render();
  await vi.waitFor(() => expect(Boolean(host.querySelector('[aria-label="Rename topic"]'))).toBe(hasMessages));
});
