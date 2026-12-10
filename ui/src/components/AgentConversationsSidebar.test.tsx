// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppearanceProvider } from "@/context/AppearanceContext";
import { APPEARANCE_STORAGE_KEY } from "@/lib/appearance";
import { AgentConversationsSidebar } from "./AgentConversationsSidebar";
const state = vi.hoisted(() => ({ pathname: "/A/chats/alice", navigate: vi.fn(), create: vi.fn(), update: vi.fn(), archive: vi.fn(), restore: vi.fn(), toggleChatSidebar: vi.fn() }));
vi.mock("@/context/CompanyContext", () => ({ useCompany: () => ({ selectedCompany: { interactionResolverGovernance: { executiveProxy: { enabled: true, proxyAgentId: "alice" } } } }) }));
vi.mock("@/context/SidebarContext", () => ({ useSidebar: () => ({ isMobile: false, toggleChatSidebar: state.toggleChatSidebar }) }));
vi.mock("@/lib/router", () => ({ useLocation: () => ({ pathname: state.pathname }), useNavigate: () => state.navigate }));
vi.mock("@/hooks/useResourceMemberships", () => ({ useResourceMemberships: () => ({ isSuccess: false }), resourceMembershipState: () => "joined" }));
vi.mock("@/hooks/useAgentChatNavigation", () => ({ useAgentChatNavigation: () => ({ companyId: "company-a", userId: "user-a", agents: { data: ["alice", "bob"].map(id => ({ id, name: id, urlKey: id, role: "general", status: "idle" })) }, chats: { data: ["one", "two", "old"].map(id => ({ id, title: id, conversationAgentId: "alice", updatedAt: "2026-12-09", archivedAt: id === "old" ? "2026-12-01" : null })) } }) }));
vi.mock("@/api/agentChats", () => ({ agentChatsApi: { createThread: state.create } }));
vi.mock("@/api/issues", () => ({ issuesApi: { update: state.update, archiveFromInbox: state.archive, unarchiveFromInbox: state.restore } }));
let root: Root; let container: HTMLDivElement; let client: QueryClient;
async function click(text: string) { await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === text || button.getAttribute("aria-label") === text)!.click()); }
beforeEach(async () => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); state.pathname = "/A/chats/alice"; state.create.mockResolvedValue({ id: "three" }); client = new QueryClient(); container = document.createElement("div"); document.body.append(container); root = createRoot(container); await act(async () => root.render(<QueryClientProvider client={client}><AgentConversationsSidebar /></QueryClientProvider>)); });
afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); vi.unstubAllGlobals(); });
it("lists independent topics and creates another for the same agent", async () => { expect(container.textContent).toContain("one"); expect(container.textContent).toContain("two"); await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="New topic"]')!.click()); expect(state.create).toHaveBeenCalledWith("company-a", "alice", {}); expect(state.navigate).toHaveBeenCalledWith("/chats/alice/three"); });
it("keeps colleagues in a searchable dropdown and hides archives by default", async () => { expect(container.textContent).not.toContain("old"); expect(container.textContent).not.toContain("bob"); await click("alice"); await click("bob"); expect(state.navigate).toHaveBeenCalledWith("/chats/bob"); });
it("renames, archives and restores topics", async () => { await click("Rename topic"); await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); expect(state.update).toHaveBeenCalledWith("one", { title: "one" }); await click("Archive topic"); expect(state.archive).toHaveBeenCalledWith("one"); await click("Show archived topics"); await click("Restore topic"); expect(state.restore).toHaveBeenCalledWith("old"); });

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

it("does not navigate back when an old create request finishes after switching agents", async () => {
  let resolve!: (value: { id: string }) => void;
  state.create.mockReturnValueOnce(new Promise(result => { resolve = result; }));
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="New topic"]')!.click());
  state.pathname = "/A/chats/bob";
  await act(async () => root.render(<QueryClientProvider client={client}><AgentConversationsSidebar /></QueryClientProvider>));
  await act(async () => resolve({ id: "late-topic" }));
  expect(state.navigate).not.toHaveBeenCalled();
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
