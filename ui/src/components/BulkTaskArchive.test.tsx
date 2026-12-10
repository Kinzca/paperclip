// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BulkTaskArchive } from "./BulkTaskArchive";

const api = vi.hoisted(() => ({
  listBulkArchiveGroups: vi.fn(),
  archiveBulkGroups: vi.fn(),
  unarchiveFromInbox: vi.fn(),
}));
vi.mock("@/api/issues", () => ({ issuesApi: api }));
vi.mock("@/api/projects", () => ({ projectsApi: { list: vi.fn().mockResolvedValue([]) } }));

it("switches scopes, archives a mixed selection directly, undoes it and resets on close", async () => {
  const terminal = { id: "done", identifier: "PAP-1", title: "Finished task" };
  const unfinished = { id: "blocked", identifier: "PAP-2", title: "Blocked task" };
  const batch = { archivedAt: "2026-12-10T12:00:00Z", issueIds: [terminal.id, unfinished.id] };
  api.listBulkArchiveGroups.mockResolvedValue([
    { ...terminal, reason: null, hasUnfinished: false, tasks: [terminal] },
    { ...unfinished, reason: null, hasUnfinished: true, tasks: [unfinished] },
    { id: "active", title: "Running task", reason: "active", taskCount: 1, tasks: [] },
  ]);
  api.archiveBulkGroups.mockResolvedValue({ archivedGroupIds: batch.issueIds, skippedGroupIds: [], undo: batch });
  api.unarchiveFromInbox.mockResolvedValue({ ok: true, restoredIssueIds: batch.issueIds });

  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const button = (label: string) => Array.from(document.querySelectorAll("button"))
    .find((element) => element.getAttribute("aria-label") === label || element.textContent?.trim() === label)!;
  const click = (element: HTMLElement) => act(async () => { element.click(); });
  const chooseScope = async (label: string, filters: object) => {
    const tab = button(label);
    await act(async () => {
      tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    await vi.waitFor(() => expect(api.listBulkArchiveGroups).toHaveBeenLastCalledWith("company", filters));
  };

  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><BulkTaskArchive companyId="company" /></QueryClientProvider>,
    ));
    await click(button("Bulk archive tasks"));
    await vi.waitFor(() => expect(api.listBulkArchiveGroups).toHaveBeenLastCalledWith("company", { closeUnfinished: "cancelled" }));
    expect(button("All cleanable").getAttribute("aria-selected")).toBe("true");
    await chooseScope("Completed & cancelled", { scope: "closed" });
    await chooseScope("Blocked & stalled", { scope: "unfinished", closeUnfinished: "cancelled" });
    await chooseScope("Routine tasks", { originKind: "routine_execution", closeUnfinished: "cancelled" });

    await click(document.querySelector<HTMLButtonElement>('button[role="checkbox"]')!);
    await vi.waitFor(() => expect(api.listBulkArchiveGroups).toHaveBeenLastCalledWith("company", {
      originKind: "routine_execution", closeUnfinished: "cancelled", includeArchived: true,
    }));
    await click(button("Cancel"));
    await click(button("Bulk archive tasks"));
    expect(button("All cleanable").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector('button[role="checkbox"]')?.getAttribute("aria-checked")).toBe("false");
    await vi.waitFor(() => expect(api.listBulkArchiveGroups).toHaveBeenLastCalledWith("company", { closeUnfinished: "cancelled" }));

    const groupCheckbox = (title: string) => Array.from(document.querySelectorAll("label"))
      .find((label) => label.textContent?.includes(title))?.querySelector<HTMLInputElement>("input")!;
    await vi.waitFor(() => expect(groupCheckbox("Running task")?.disabled).toBe(true));
    expect(document.body.textContent).toContain("Running · protected");
    await click(groupCheckbox("Finished task"));
    expect(button("Archive selected (1 groups · 1 tasks)")).toBeDefined();
    await click(groupCheckbox("Blocked task"));
    await click(button("Close & archive (2 groups · 2 tasks)"));
    expect(api.archiveBulkGroups).toHaveBeenCalledExactlyOnceWith("company", { closeUnfinished: "cancelled" }, [
      { id: terminal.id, taskIds: [terminal.id] },
      { id: unfinished.id, taskIds: [unfinished.id] },
    ]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("Archived 2 groups · 2 tasks"));
    await click(button("Undo archive"));
    expect(api.unarchiveFromInbox).toHaveBeenCalledExactlyOnceWith(terminal.id, batch);
    await vi.waitFor(() => expect(document.body.textContent).toContain("Restored 2 tasks"));
    await click(button("Close"));
    await click(button("Bulk archive tasks"));
    expect(document.body.textContent).not.toContain("Restored 2 tasks");
    expect(button("Archive selected (0 groups · 0 tasks)").disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    environment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});
