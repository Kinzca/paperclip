// @vitest-environment jsdom
import { act, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHAT_REFERENCE_TYPE } from "@/lib/chatReferences";
import { issuesApi } from "@/api/issues";
import { AgentChat } from "./AgentChat";
const state = vi.hoisted(() => ({ chatId: undefined as string | undefined, search: "", get: vi.fn(), thread: vi.fn(), create: vi.fn(), send: vi.fn(), update: vi.fn(), comments: vi.fn(), navigate: vi.fn(), hasMessages: false }));
const sidebar = vi.hoisted(() => ({ usesIconRail: true, isMobile: false, contextualSidebarOpen: true, toggleSidebar: vi.fn() }));
vi.mock("@/context/AppearanceContext", () => ({ useAppearance: () => sidebar }));
vi.mock("@/context/SidebarContext", () => ({ useSidebar: () => sidebar }));
const agentId = "22222222-2222-4222-8222-222222222222";
const chatId = "11111111-1111-4111-8111-111111111111";
vi.mock("@/components/task-side-panel", () => ({ TaskSidePanel: () => null }));
vi.mock("@/context/DialogContext", () => ({ useDialogActions: () => ({ openNewIssue: vi.fn() }) }));
vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: "company" }) }));
vi.mock("@/hooks/useAgentChatEnabled", () => ({ useAgentChatEnabled: () => ({ enabled: true, loaded: true }) }));
vi.mock("@/lib/router", () => ({ useParams: () => ({ agentRef: "alice", chatId: state.chatId }), useNavigate: () => state.navigate, useLocation: () => ({ search: state.search }) }));
vi.mock("@/api/agents", () => ({ agentsApi: { list: async () => [{ id: "22222222-2222-4222-8222-222222222222", companyId: "company", name: "Alice", urlKey: "alice" }] } }));
vi.mock("@/api/auth", () => ({ authApi: { getSession: async () => ({ user: { id: "user" } }) } }));
vi.mock("@/api/agentChats", () => ({ agentChatsApi: { get: state.get, getThread: state.thread, createThread: state.create } }));
vi.mock("@/api/issues", () => ({ issuesApi: { addComment: state.send, update: state.update, listComments: state.comments } }));
vi.mock("@/components/ChatHandoffTracker", () => ({ ChatHandoffTracker: ({ chatId, children }: { chatId?: string; children: (controls: ReactNode) => ReactNode }) => children(<div data-tracker={chatId ?? "draft"} />) }));
vi.mock("./IssueDetail", () => ({
  TaskDetailSurface: ({ conversation }: { conversation: {
    issue: { id: string } | null;
    ensureIssue: (body: string) => Promise<{ id: string }>;
    prepareMessage: (body: string) => Promise<string>;
    onMessageSent: () => Promise<void>;
    composerReferences: ReactNode;
    onMessagePresenceChange: (present: boolean) => void;
  } }) => {
    useEffect(() => conversation.onMessagePresenceChange(state.hasMessages), [conversation.onMessagePresenceChange]);
    return <>{conversation.composerReferences}<button data-chat={conversation.issue?.id ?? "draft"} onClick={() => {
      const body = "Clarify this goal";
      void (async () => {
        const message = await conversation.prepareMessage(body);
        const issue = await conversation.ensureIssue(body);
        await issuesApi.addComment(issue.id, message);
        await conversation.onMessageSent();
      })().catch(() => {});
    }}>Send</button></>;
  },
}));
let root: Root; let host: HTMLDivElement; let client: QueryClient;
async function render() { await act(async () => root.render(<QueryClientProvider client={client}><AgentChat /></QueryClientProvider>)); await vi.waitFor(() => expect(host.querySelector("[data-chat]") ?? host.textContent?.includes("not found")).toBeTruthy()); }
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); localStorage.clear(); vi.clearAllMocks(); state.chatId = undefined; state.search = ""; state.hasMessages = false; state.get.mockResolvedValue(null); state.thread.mockResolvedValue({ id: chatId, title: "Topic", conversationAgentId: agentId }); state.send.mockResolvedValue({}); state.comments.mockResolvedValue([{ body: "Latest reply" }]); state.create.mockResolvedValue({ id: chatId, title: "Topic", conversationAgentId: agentId }); client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); vi.unstubAllGlobals(); });
it("keeps the old agent deep link as an unsaved draft until first send", async () => {
  await render();
  expect(host.querySelector('[data-chat="draft"]')).not.toBeNull();
  expect(state.get).toHaveBeenCalledWith("company", agentId);
  expect(state.create).not.toHaveBeenCalled();
  expect(state.thread).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLButtonElement>("[data-chat]")!.click());
  expect(state.create).toHaveBeenCalledWith("company", agentId, { title: "Clarify this goal" });
  expect(state.send).toHaveBeenCalledWith(chatId, "Clarify this goal");
  expect(state.navigate).toHaveBeenCalledWith(`/chats/alice/${chatId}`, { replace: true, state: { freshChatAt: expect.any(Number) } });
});

function dragReference(type: string, threadId = "33333333-3333-4333-8333-333333333333") {
  const href = `/chats/alice/${threadId}`;
  const payload = { threadId, href, agentRef: "alice", identifier: "PAP-42", title: "Previous conversation" };
  const dataTransfer = { types: [CHAT_REFERENCE_TYPE], getData: () => JSON.stringify(payload) };
  host.querySelector(".chat-conversation-body")!.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer }));
}

it("opens an explicit draft without loading the previous topic and retries a failed message on the same thread", async () => {
  state.search = "?new=1";
  state.send.mockRejectedValueOnce(new Error("First send failed"));
  await render();
  expect(state.get).not.toHaveBeenCalled();
  expect(state.create).not.toHaveBeenCalled();
  await act(async () => dragReference("dragenter"));
  expect(host.textContent).toContain("Drop to quote conversation");
  await act(async () => { dragReference("drop"); dragReference("drop"); });
  expect(host.querySelectorAll('[aria-label="Remove quoted conversation"]')).toHaveLength(1);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove quoted conversation"]')!.click());
  expect(host.textContent).not.toContain("Previous conversation");
  await act(async () => dragReference("drop"));
  await act(async () => host.querySelector<HTMLButtonElement>("[data-chat]")!.click());
  expect(state.navigate).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Previous conversation");
  await act(async () => host.querySelector<HTMLButtonElement>("[data-chat]")!.click());
  expect(state.create).toHaveBeenCalledOnce();
  expect(state.send).toHaveBeenLastCalledWith(chatId, expect.stringMatching(/Previous conversation.*\n.*PAP-42.*\n.*Latest reply\n\nClarify this goal/));
  expect(state.navigate).toHaveBeenCalledWith(`/chats/alice/${chatId}`, { replace: true, state: { freshChatAt: expect.any(Number) } });
  expect(host.textContent).not.toContain("Previous conversation");
});

it("ignores self-references and clears other references when switching threads", async () => {
  state.chatId = chatId;
  await render();
  await act(async () => dragReference("drop", chatId));
  expect(host.textContent).not.toContain("Previous conversation");
  await act(async () => dragReference("drop"));
  expect(host.textContent).toContain("Previous conversation");
  state.chatId = undefined;
  state.search = "?new=1";
  await render();
  expect(host.textContent).not.toContain("Previous conversation");
});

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

it.each(["blur", "enter", "escape", "unchanged", "empty"])("finishes a header rename by %s", async action => {
  state.chatId = chatId;
  state.hasMessages = true;
  state.update.mockResolvedValue({ id: chatId, title: "Renamed", conversationAgentId: agentId });
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Rename topic"]')!.click());
  const input = host.querySelector<HTMLInputElement>('[aria-label="Topic title"]')!;
  input.value = action === "unchanged" ? " Topic " : action === "empty" ? " " : " Renamed ";
  await act(async () => {
    if (action === "enter" || action === "escape") {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: action === "enter" ? "Enter" : "Escape", bubbles: true }));
    }
    input.blur();
  });
  expect(host.querySelector('[aria-label="Topic title"]')).toBeNull();
  if (action === "blur" || action === "enter") {
    expect(state.update).toHaveBeenCalledOnce();
    expect(state.update).toHaveBeenCalledWith(chatId, { title: "Renamed" });
  } else expect(state.update).not.toHaveBeenCalled();
});

it.each([
  [true, false, false, true], [true, false, true, false],
  [false, false, false, false], [true, true, false, false],
])("keeps the collapsed rail toggle inside the fixed-height chat header (%s %s %s)", async (usesIconRail, isMobile, contextualSidebarOpen, shows) => {
  Object.assign(sidebar, { usesIconRail, isMobile, contextualSidebarOpen });
  await render();
  const header = host.querySelector(".chat-conversation-header")!;
  const button = header.querySelector<HTMLButtonElement>('[aria-label="Expand contextual drawer"]');
  expect(!!button).toBe(shows);
  expect(host.querySelectorAll('[aria-label="Expand contextual drawer"]')).toHaveLength(shows ? 1 : 0);
  expect(header.classList.contains("h-14")).toBe(true);
  expect(header.previousElementSibling).toBeNull();
  if (button) { expect(header.firstElementChild).toBe(button); await act(async () => button.click()); expect(sidebar.toggleSidebar).toHaveBeenCalled(); }
});
