import { queryKeys } from "@/lib/queryKeys";
// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatHandoffTracker } from "./ChatHandoffTracker";
const state = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn(), archive: vi.fn() }));
vi.mock("@/api/agentChats", () => ({ agentChatsApi: { listHandoffs: state.list } }));
vi.mock("@/api/issues", () => ({ issuesApi: { markRead: state.read, archiveFromInbox: state.archive, listAllArchivedChats: async () => [] } }));
vi.mock("@/lib/router", () => ({ Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a> }));
let root: Root; let container: HTMLDivElement; let client: QueryClient;
async function render(chatId: string) { await act(async () => root.render(<QueryClientProvider client={client}><ChatHandoffTracker chatId={chatId} companyId="company" userId="user" /></QueryClientProvider>)); }
async function click(text: string) { await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === text || button.getAttribute("aria-label") === text)!.click()); }
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); container = document.createElement("div"); document.body.append(container); root = createRoot(container); state.list.mockResolvedValue([{ issueId: "task", title: "Delivery", identifier: "PAP-1", status: "done", subtaskDoneCount: 3, subtaskTotalCount: 5, isLive: false, liveDescendantCount: 0, projectName: "Project", workspaceBranch: "feature/topic", workspaceCwd: "/data/work/topic", deliverableCounts: { total: 2 } }]); });
afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); vi.unstubAllGlobals(); });
it.each(["chat:agent", "not-a-uuid"])("keeps draft %s offline even when expanded", async id => { await render(id); await click("Open handoff tracker"); expect(state.list).not.toHaveBeenCalled(); expect(container.textContent).toContain("Send your first message"); expect(container.textContent).not.toContain("Validation error"); });
it("starts folded, renders progress, branch and worktree and accepts a delivery", async () => { await render("11111111-1111-4111-8111-111111111111"); expect(container.querySelector(".chat-workbench[aria-hidden=true][inert]")).not.toBeNull(); await click("Open handoff tracker"); expect(container.textContent).toContain("3/5"); expect(container.textContent).toContain("feature/topic"); expect(container.textContent).toContain("/data/work/topic"); await vi.waitFor(() => expect(container.textContent).toContain("Accept and archive")); client.setQueryData(queryKeys.issues.listMineByMe("company"), [{ id: "task" }]); await click("Accept and archive"); expect(client.getQueryData(queryKeys.issues.listMineByMe("company"))).toEqual([]); expect(state.read).toHaveBeenCalledWith("task"); expect(state.archive).toHaveBeenCalledWith("task", true, true); });


it("switches from a compact floating summary to the workbench", async () => {
  await render("11111111-1111-4111-8111-111111111111");
  await click("Outputs & tasks");
  expect(container.querySelector('[data-workbench="floating"] > .chat-conversation-content')).not.toBeNull();
  expect(container.querySelector('[data-workbench="floating"] > .chat-handoff-column > .chat-floating-card.appearance-elevated')).not.toBeNull();
  expect(container.querySelector(".chat-workbench[data-collapsed=true]")).not.toBeNull();
  await click("View all");
  expect(container.querySelector(".chat-floating-card")).toBeNull();
  expect(container.querySelector(".chat-workbench[data-collapsed=false]:not(.appearance-elevated)")).not.toBeNull();
  await click("Expand workbench");
  expect(container.querySelector('[data-workbench="wide"] > .chat-handoff-column > .chat-workbench-wide')).not.toBeNull();
  await click("Conversation details");
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Conversation details");
  const workbench = container.querySelector(".chat-workbench");
  await act(async () => workbench!.querySelector<HTMLButtonElement>('[aria-label="Close handoff tracker"]')!.click());
  expect(container.querySelector(".chat-workbench[aria-hidden=true][inert]")).toBe(workbench);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Open handoff tracker");
});
