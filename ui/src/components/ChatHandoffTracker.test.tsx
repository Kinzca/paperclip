// @vitest-environment jsdom
import { queryKeys } from "@/lib/queryKeys";
import type { ChatHandoffTaskSummary } from "@paperclipai/shared";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatHandoffTracker } from "./ChatHandoffTracker";
const state = vi.hoisted(() => ({ list: vi.fn(), archived: vi.fn(), read: vi.fn(), archive: vi.fn() }));
vi.mock("@/api/agentChats", () => ({ agentChatsApi: { listHandoffs: state.list } }));
vi.mock("@/api/issues", () => ({ issuesApi: { markRead: state.read, archiveFromInbox: state.archive, listAllArchivedChats: state.archived } }));
vi.mock("@/lib/router", () => ({ Link: ({ children, to, ...props }: ComponentProps<"a"> & { to: string }) => <a href={to} {...props}>{children}</a> }));
let root: Root; let container: HTMLDivElement; let client: QueryClient;
async function render(chatId?: string, freshChatAt?: number) { await act(async () => root.render(<QueryClientProvider client={client}><ChatHandoffTracker chatId={chatId} freshChatAt={freshChatAt} companyId="company" userId="user">{(controls, _actions, slot) => <><div className="chat-conversation-header flex w-full">{controls}</div><div className="flex min-h-0 min-w-0 flex-1"><div className="chat-conversation-body min-w-0 flex-1" />{slot}</div></>}</ChatHandoffTracker></QueryClientProvider>)); }
async function click(text: string) { await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === text || button.getAttribute("aria-label") === text)!.click()); }
const chatId = "11111111-1111-4111-8111-111111111111";
const queryKey = ["chat-handoffs", "company", "user", chatId];
function task(issueId: string, status: ChatHandoffTaskSummary["status"] = "done") {
  return {
    issueId, title: "Delivery", identifier: issueId, status, subtaskDoneCount: 3, subtaskTotalCount: 5,
    isLive: status === "in_progress", liveDescendantCount: 0, projectName: "Project",
    workspaceBranch: "feature/topic", workspaceCwd: "/data/work/topic", deliverableCounts: { total: 2 },
  };
}
async function dispatch(...tasks: ReturnType<typeof task>[]) {
  state.list.mockResolvedValue(tasks);
  await act(async () => client.invalidateQueries({ queryKey }));
}
function floatingCard() {
  return container.querySelector('.chat-floating-card[aria-label="Task handoffs"]');
}
async function loadHistory() {
  await render(chatId);
  await act(async () => vi.waitFor(() => expect(client.getQueryState(queryKey)?.status).toBe("success")));
  await vi.waitFor(() => expect(state.archived).toHaveBeenCalled());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  state.list.mockResolvedValue([task("task")]);
  state.archived.mockResolvedValue([]);
});
afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); vi.unstubAllGlobals(); });
it.each(["chat:agent", "not-a-uuid"])("keeps draft %s offline even when expanded", async id => { await render(id); await click("Open handoff tracker"); expect(state.list).not.toHaveBeenCalled(); expect(container.textContent).toContain("Send your first message"); expect(container.textContent).not.toContain("Validation error"); });
it("starts folded, renders progress, branch and worktree and accepts a delivery", async () => { await render("11111111-1111-4111-8111-111111111111"); expect(container.querySelector(".chat-workbench[aria-hidden=true][inert]")).not.toBeNull(); await click("Open handoff tracker"); expect(container.textContent).toContain("3/5"); expect(container.textContent).toContain("feature/topic"); expect(container.textContent).toContain("/data/work/topic"); await vi.waitFor(() => expect(container.textContent).toContain("Accept and archive")); client.setQueryData(queryKeys.issues.listMineByMe("company"), [{ id: "task" }]); await click("Accept and archive"); expect(client.getQueryData(queryKeys.issues.listMineByMe("company"))).toEqual([]); expect(state.read).toHaveBeenCalledWith("task"); expect(state.archive).toHaveBeenCalledWith("task", true, true); });


it("switches from a compact floating summary to the workbench", async () => {
  await render("11111111-1111-4111-8111-111111111111");
  await click("Task handoffs");
  expect(container.querySelector('[data-workbench="closed"] > .chat-conversation-content')).not.toBeNull();
  expect(container.querySelector('[data-workbench="closed"] .chat-floating-slot[data-open="true"] > .chat-floating-card.appearance-elevated')).not.toBeNull();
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

it("deduplicates worktrees and exposes compact archive actions for terminal tasks", async () => {
  state.list.mockResolvedValue([
    { ...task("PAP-1"), proxyAttention: { handlingState: "escalated_to_board" } },
    task("PAP-2"),
    task("already-archived"),
    { ...task("PAP-3", "blocked"), projectName: null, workspaceBranch: null, workspaceCwd: null },
  ]);
  state.archived.mockResolvedValue([{ id: "already-archived" }]);
  await loadHistory();
  await click("Task handoffs");
  const card = floatingCard()!;
  await vi.waitFor(() => expect(card.querySelectorAll('button[aria-label="Accept and archive"], button[aria-label="Accept & archive all"]')).toHaveLength(3));
  expect(card.textContent?.match(/feature\/topic/g)).toHaveLength(1);
  expect(card.querySelector('button[aria-label="Accept & archive all"][data-size="icon-xs"]')).not.toBeNull();
  expect(card.querySelectorAll('[data-state="blocked"]')).toHaveLength(1);
  expect(card.querySelector('a[href="/issues/already-archived"]')).toBeNull();
  expect(card.querySelector('a[href="/issues/PAP-1"]')?.previousElementSibling?.getAttribute("data-state")).toBe("done");
  await click("Accept & archive all");
  expect(state.archive.mock.calls).toEqual([["PAP-1", true, true], ["PAP-2", true, true]]);
});

it("opens on new dispatch, respects Escape and close, and opens again for another dispatch", async () => {
  await loadHistory();
  expect(floatingCard()).toBeNull();
  const first = task("PAP-2", "in_progress");
  await dispatch(task("task"), first);
  await vi.waitFor(() => expect(floatingCard()).not.toBeNull());
  await act(async () => floatingCard()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(floatingCard()).toBeNull();
  await dispatch(task("task"), first);
  expect(floatingCard()).toBeNull();
  const second = task("PAP-3", "in_progress");
  await dispatch(task("task"), first, second);
  await vi.waitFor(() => expect(floatingCard()).not.toBeNull());
  await click("Close");
  await dispatch(task("task"), first, second);
  expect(floatingCard()).toBeNull();
});

it("keeps the workbench open on dispatch", async () => {
  await loadHistory();
  await click("Open handoff tracker");
  await dispatch(task("task"), task("PAP-2", "in_progress"));
  await vi.waitFor(() => expect(container.querySelector(".chat-workbench[data-collapsed=false]")?.textContent).toContain("PAP-2"));
  expect(floatingCard()).toBeNull();
});

it.each(["draft transition", "new-route remount"])("opens for the first dispatch after %s", async mode => {
  state.list.mockResolvedValue([task("PAP-1", "in_progress")]);
  if (mode === "draft transition") await render();
  await render(chatId, mode === "new-route remount" ? Date.now() : undefined);
  await vi.waitFor(() => expect(floatingCard()).not.toBeNull());
});

it("caps and prioritizes single-line tasks and sources without scrolling", async () => {
  state.list.mockResolvedValue([
    task("idle", "todo"), task("done"), task("blocked", "blocked"),
    { ...task("live", "in_progress"), executionWorkspaceId: "workspace" },
    { ...task("other"), workspaceBranch: "other" },
    { ...task("third"), workspaceBranch: "third" },
  ]);
  await loadHistory();
  await click("Task handoffs");
  const card = floatingCard()!;
  expect(card.classList.contains("absolute")).toBe(false);
  const header = container.querySelector(".chat-conversation-header")!;
  const body = container.querySelector(".chat-conversation-body")!;
  expect(header.contains(card)).toBe(false);
  expect(body.nextElementSibling).toBe(card.closest(".chat-floating-slot"));
  expect(header.parentElement).toBe(body.parentElement?.parentElement);
  expect(card.closest(".chat-floating-slot")?.parentElement?.className).toContain("flex-1");
  expect(card.querySelector('[class*="overflow-y-auto"], [class*="max-h-72"], [class*="line-clamp"]')).toBeNull();
  const links = [...card.querySelectorAll('a[href^="/issues/"]')];
  expect(links.map(link => link.getAttribute("href"))).toEqual(["/issues/live", "/issues/blocked", "/issues/done"]);
  for (const link of links) {
    expect(link.classList.contains("truncate")).toBe(true);
    expect(link.parentElement?.classList.contains("h-7")).toBe(true);
  }
  const source = card.querySelector('a[href="/execution-workspaces/workspace"]')!;
  expect(source.classList.contains("h-7")).toBe(true);
  expect(source.querySelector("span")?.classList.contains("truncate")).toBe(true);
  expect(card.textContent?.match(/feature\/topic/g)).toHaveLength(1);
  expect(card.textContent?.match(/Project · /g)).toHaveLength(2);
  expect(card.textContent).not.toContain("Project · third");
  expect(card.textContent).toContain("View all(6)");
  expect(container.querySelector('[data-workbench="closed"] > .chat-handoff-column[inert]')).not.toBeNull();
  await act(async () => card.querySelector<HTMLButtonElement>('[aria-label="Accept and archive"]')!.click());
  expect(state.read).toHaveBeenCalledWith("done");
  expect(state.archive).toHaveBeenCalledWith("done", true, true);
  await act(async () => [...card.querySelectorAll("button")].find(button => button.textContent?.startsWith("View all"))!.click());
  expect(container.querySelector('[data-workbench="normal"]')).not.toBeNull();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Close handoff tracker");
});
