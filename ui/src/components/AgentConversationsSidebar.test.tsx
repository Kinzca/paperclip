// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppearanceProvider } from "@/context/AppearanceContext";
import { APPEARANCE_STORAGE_KEY } from "@/lib/appearance";
import { CHAT_REFERENCE_TYPE } from "@/lib/chatReferences";
import { AgentConversationsSidebar } from "./AgentConversationsSidebar";
const state = vi.hoisted(() => ({ pathname: "/A/chats/alice", search: "", navigate: vi.fn(), create: vi.fn(), update: vi.fn(), archive: vi.fn(), restore: vi.fn(), toggleChatSidebar: vi.fn() }));
vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ selectedCompany: { interactionResolverGovernance: { executiveProxy: { enabled: true, proxyAgentId: "alice" } } } }) }));
vi.mock("@/context/SidebarContext", () => ({ useSidebar: () => ({ isMobile: false, toggleChatSidebar: state.toggleChatSidebar }) }));
vi.mock("@/lib/router", () => ({ useLocation: () => ({ pathname: state.pathname, search: state.search }), useNavigate: () => state.navigate }));
vi.mock("@/hooks/useResourceMemberships", () => ({ useResourceMemberships: () => ({ isSuccess: false }), resourceMembershipState: () => "joined" }));
vi.mock("@/hooks/useAgentChatNavigation", () => ({ useAgentChatNavigation: () => ({ companyId: "company-a", userId: "user-a", agents: { data: ["alice", "bob"].map(id => ({ id, name: id, urlKey: id, role: "general", status: "idle" })) }, chats: { data: ["one", "two", "old"].map(id => ({ id, title: id, conversationAgentId: "alice", updatedAt: "2026-12-09", archivedAt: id === "old" ? "2026-12-01" : null })) } }) }));
vi.mock("@/api/agentChats", () => ({ agentChatsApi: { createThread: state.create } }));
vi.mock("@/api/issues", () => ({ issuesApi: { update: state.update, archiveFromInbox: state.archive, unarchiveFromInbox: state.restore } }));
let root: Root; let container: HTMLDivElement; let client: QueryClient;
async function click(text: string) { await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === text || button.getAttribute("aria-label") === text)!.click()); }
beforeEach(async () => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); state.pathname = "/A/chats/alice"; state.search = ""; localStorage.clear(); state.create.mockResolvedValue({ id: "three" }); client = new QueryClient(); container = document.createElement("div"); document.body.append(container); root = createRoot(container); await act(async () => root.render(<QueryClientProvider client={client}><AgentConversationsSidebar /></QueryClientProvider>)); });
afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); vi.unstubAllGlobals(); });
it("opens an unpersisted new-chat draft and clears the active row", async () => {
  state.pathname = "/A/chats/alice/one";
  state.search = "?new=1";
  await act(async () => root.render(<QueryClientProvider client={client}><AgentConversationsSidebar /></QueryClientProvider>));
  expect(container.querySelector('[aria-current="page"]')).toBeNull();
  await click("New topic");
  expect(state.create).not.toHaveBeenCalled();
  expect(state.navigate).toHaveBeenCalledWith("/chats/alice?new=1");
});

it("shows archives in a collapsed section without a header toggle", async () => {
  expect(container.querySelector('[aria-label="Show archived topics"]')).toBeNull();
  const details = container.querySelector("details")!;
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")?.textContent).toBe("Archived (1)");
  details.open = true;
  await click("Restore topic");
  expect(state.restore).toHaveBeenCalledWith("old");
  details.open = false;
  state.pathname = "/A/chats/alice/old";
  await act(async () => root.render(<QueryClientProvider client={client}><AgentConversationsSidebar /></QueryClientProvider>));
  expect(container.querySelector("details")?.open).toBe(true);
  state.pathname = "/A/chats/bob";
  await act(async () => root.render(<QueryClientProvider client={client}><AgentConversationsSidebar /></QueryClientProvider>));
  expect(container.querySelector("details")).toBeNull();
});

it("renames by double click while a single click navigates", async () => {
  await click("one");
  expect(state.navigate).toHaveBeenCalledWith("/chats/alice/one");
  const title = container.querySelector('[title="Double-click to rename"]')!;
  await act(async () => title.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Topic title");
  await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(state.update).toHaveBeenCalledWith("one", { title: "one" });
  await click("Archive topic");
  expect(state.archive).toHaveBeenCalledWith("one");
});

it("pins, restores pin order after remount, and unpins", async () => {
  const key = "paperclip.chat.pinned-threads.v1:company-a:user-a";
  const buttons = container.querySelectorAll<HTMLButtonElement>('[aria-label="Pin topic"]');
  await act(async () => buttons[1]!.click());
  expect(localStorage.getItem(key)).toBe('["two"]');
  await act(async () => root.render(null));
  await act(async () => root.render(<QueryClientProvider client={client}><AgentConversationsSidebar /></QueryClientProvider>));
  const order = () => [...container.querySelectorAll('[title="Double-click to rename"]')].map(item => item.textContent);
  expect(order().slice(0, 2)).toEqual(["two", "one"]);
  expect(container.querySelector('[aria-label="Pinned topic"]')).not.toBeNull();
  await click("Unpin topic");
  expect(order().slice(0, 2)).toEqual(["one", "two"]);
  expect(localStorage.getItem(key)).toBe("[]");
});

it("drags a chat reference and plain-text fallback", async () => {
  const transfer = { setData: vi.fn(), effectAllowed: "" };
  const event = Object.assign(new Event("dragstart", { bubbles: true }), { dataTransfer: transfer });
  await act(async () => container.querySelector('[draggable="true"]')!.dispatchEvent(event));
  expect(transfer.setData).toHaveBeenCalledWith(CHAT_REFERENCE_TYPE, JSON.stringify({
    threadId: "one", title: "one", identifier: null, agentRef: "alice", href: "/chats/alice/one",
  }));
  expect(transfer.setData).toHaveBeenCalledWith("text/plain", "one · /chats/alice/one");
  expect(transfer.effectAllowed).toBe("copy");
});

it("searches all colleagues while their group remains folded", async () => {
  await click("alice");
  const input = container.querySelector<HTMLInputElement>('[aria-label="Find an agent"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "bob");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const results = container.querySelector('nav[aria-label="Search results"]');
  expect(results?.textContent).toBe("bob");
  await click("bob");
  expect(state.navigate).toHaveBeenCalledWith("/chats/bob");
});

it("reveals topic search on demand and filters the topic list", async () => {
  expect(container.querySelector('[aria-label="Search topics"][placeholder]')).toBeNull();
  await click("Search topics");
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Search topics"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "two");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.textContent).toContain("two");
  expect(container.textContent).not.toContain("one");
});

it("owns the collapse control in Desktop Minimal too", async () => {
  expect(container.querySelector('[aria-label="Collapse chat sidebar"]')).not.toBeNull();
  localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify({ preset: "desktop-minimal" }));
  try {
    await act(async () => root.render(
      <AppearanceProvider><QueryClientProvider client={client}><AgentConversationsSidebar /></QueryClientProvider></AppearanceProvider>,
    ));
    expect(container.querySelectorAll('[aria-label="Collapse chat sidebar"]')).toHaveLength(1);
    await click("Collapse chat sidebar");
    expect(state.toggleChatSidebar).toHaveBeenCalledOnce();
    expect(container.querySelector('[aria-label="Search topics"]')).not.toBeNull();
  } finally {
    localStorage.removeItem(APPEARANCE_STORAGE_KEY);
  }
});
