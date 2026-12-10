// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatHandoffTaskSummary } from "@paperclipai/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatHandoffStrip, handoffIsBlocked } from "./ChatHandoffStrip";
import { ChatHandoffTracker } from "./ChatHandoffTracker";

const api = vi.hoisted(() => ({ list: vi.fn(), archive: vi.fn(), archived: vi.fn() }));
vi.mock("@/api/agentChats", () => ({ agentChatsApi: { listHandoffs: api.list } }));
vi.mock("@/api/issues", () => ({ issuesApi: { archiveFromInbox: api.archive, listAllArchivedChats: api.archived } }));
vi.mock("@/lib/router", () => ({ Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a> }));

function task(issueId: string, status: ChatHandoffTaskSummary["status"], isLive = false): ChatHandoffTaskSummary {
  return { issueId, status, isLive, identifier: null, title: `Task ${issueId}`, priority: "medium",
    assigneeAgentId: null, updatedAt: new Date(), completedAt: null, parentId: null,
    projectId: null, projectName: null, subtaskDoneCount: 1, subtaskTotalCount: 1,
    liveDescendantCount: 0, executionWorkspaceId: null, workspaceBranch: null, workspaceCwd: null,
    deliverableCounts: { documents: 0, attachments: 0, workProducts: 0, total: 0 },
    proxyAttention: null, handoffCreatedAt: new Date() };
}

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
});

it.each([
  [task("B", "in_progress", true), "In progress · 1/2 · 1 running", 1],
  [task("B", "todo"), "Pending · 1/2 completed", 1],
  [task("B", "blocked"), "Blocked · 1/2 · 1 blocked", 1],
  [task("B", "done"), "2/2 completed", 2],
] as const)("renders progress and opens task chips", async (second, label, done) => {
  const onOpen = vi.fn();
  await act(async () => root.render(<ChatHandoffStrip handoffs={[task("A", "done"), second]}
    archivableIds={[]} accepting={false} onAccept={vi.fn()} onOpen={onOpen} />));
  expect(container.textContent).toContain(label);
  const progress = container.querySelector('[role="progressbar"]');
  expect(progress?.getAttribute("aria-valuenow")).toBe(String(done));
  expect(progress?.getAttribute("aria-valuemax")).toBe("2");
  expect(container.querySelector('[aria-label="Outputs & tasks"]')).toBeNull();
  expect(container.querySelector('[aria-expanded="false"]')).not.toBeNull();
  expect(container.querySelector('button[title="Task B"]')).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Toggle handoff tracks"]')!.click());
  const chip = container.querySelector<HTMLButtonElement>('button[title="Task B"]')!;
  expect(chip.textContent).toContain("1/1");
  await act(async () => chip.click());
  expect(onOpen).toHaveBeenCalledWith("B");
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Toggle handoff tracks"]')!.click());
  expect(container.querySelector('button[title="Task B"]')).toBeNull();
});

it("archives each completed unarchived task from the strip", async () => {
  api.list.mockResolvedValue([task("A", "done"), task("B", "done"), task("C", "done"), task("D", "blocked")]);
  api.archived.mockResolvedValue([{ id: "C" }]);
  api.archive.mockResolvedValue(undefined);
  await act(async () => root.render(<QueryClientProvider client={client}>
    <ChatHandoffTracker chatId="11111111-1111-4111-8111-111111111111" companyId="company" userId="user">
      {(_controls, tracker) => <ChatHandoffStrip handoffs={tracker.tasks} archivableIds={tracker.archivableIds}
        accepting={tracker.accepting} error={tracker.error} onAccept={tracker.acceptAll} onOpen={tracker.openWorkbench} />}
    </ChatHandoffTracker>
  </QueryClientProvider>));
  const accept = () => [...container.querySelectorAll("button")].find(button => button.textContent === "Accept & archive all");
  await vi.waitFor(() => expect(accept()).toBeDefined());
  await act(async () => accept()!.click());
  expect(api.archive.mock.calls).toEqual([["A", true, true], ["B", true, true]]);
});

it.each(["done", "cancelled"] as const)("never blocks a terminal %s handoff with old proxy attention", status => {
  const terminal = task("terminal", status);
  terminal.proxyAttention = { handlingState: "escalated_to_board" } as NonNullable<ChatHandoffTaskSummary["proxyAttention"]>;
  expect(handoffIsBlocked(terminal)).toBe(false);
});
