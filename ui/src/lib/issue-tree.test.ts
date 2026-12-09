import { describe, expect, it } from "vitest";
import type { Issue } from "@paperclipai/shared";
import { buildIssueTree, collectIssueTreeProgress, countDescendants, filterIssueDescendants, isWorkflowExecutionWrapper } from "./issue-tree";

function makeIssue(id: string, parentId: string | null = null): Issue {
  return {
    id,
    identifier: id.toUpperCase(),
    companyId: "company-1",
    projectId: null,
    projectWorkspaceId: null,
    goalId: null,
    parentId,
    title: `Issue ${id}`,
    description: null,
    status: "todo",
    workMode: "standard",
    priority: "medium",
    reviewPolicy: null,
    assigneeAgentId: null,
    assigneeUserId: null,
    responsibleUserId: null,
    createdByAgentId: null,
    createdByUserId: null,
    issueNumber: 1,
    requestDepth: 0,
    billingCode: null,
    assigneeAdapterOverrides: null,
    executionWorkspaceId: null,
    executionWorkspacePreference: null,
    executionWorkspaceSettings: null,
    checkoutRunId: null,
    executionRunId: null,
    executionAgentNameKey: null,
    executionLockedAt: null,
    startedAt: null,
    completedAt: null,
    cancelledAt: null,
    hiddenAt: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    labels: [],
    labelIds: [],
    myLastTouchAt: null,
    lastExternalCommentAt: null,
    isUnreadForMe: false,
  };
}

describe("buildIssueTree", () => {
  it("returns all items as roots when no parent-child relationships exist", () => {
    const items = [makeIssue("a"), makeIssue("b"), makeIssue("c")];
    const { roots, childMap } = buildIssueTree(items);
    expect(roots.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(childMap.size).toBe(0);
  });

  it("places children under their parent and excludes them from roots", () => {
    const parent = makeIssue("parent");
    const child1 = makeIssue("child1", "parent");
    const child2 = makeIssue("child2", "parent");
    const { roots, childMap } = buildIssueTree([parent, child1, child2]);
    expect(roots.map((r) => r.id)).toEqual(["parent"]);
    expect(childMap.get("parent")?.map((c) => c.id)).toEqual(["child1", "child2"]);
  });

  it("handles multiple levels of nesting", () => {
    const grandparent = makeIssue("gp");
    const parent = makeIssue("p", "gp");
    const child = makeIssue("c", "p");
    const { roots, childMap } = buildIssueTree([grandparent, parent, child]);
    expect(roots.map((r) => r.id)).toEqual(["gp"]);
    expect(childMap.get("gp")?.map((i) => i.id)).toEqual(["p"]);
    expect(childMap.get("p")?.map((i) => i.id)).toEqual(["c"]);
  });

  it("promotes orphaned sub-tasks (parent not in list) to root level", () => {
    // child references a parent that is not in the items array (e.g. filtered out)
    const child = makeIssue("child", "missing-parent");
    const unrelated = makeIssue("unrelated");
    const { roots, childMap } = buildIssueTree([child, unrelated]);
    expect(roots.map((r) => r.id)).toEqual(["child", "unrelated"]);
    expect(childMap.size).toBe(0);
  });

  it("returns empty roots and empty childMap for an empty list", () => {
    const { roots, childMap } = buildIssueTree([]);
    expect(roots).toEqual([]);
    expect(childMap.size).toBe(0);
  });

  it("preserves list order within roots and within children", () => {
    const p1 = makeIssue("p1");
    const p2 = makeIssue("p2");
    const c1 = makeIssue("c1", "p1");
    const c2 = makeIssue("c2", "p1");
    const { roots, childMap } = buildIssueTree([p1, c1, p2, c2]);
    expect(roots.map((r) => r.id)).toEqual(["p1", "p2"]);
    expect(childMap.get("p1")?.map((c) => c.id)).toEqual(["c1", "c2"]);
  });
});

describe("countDescendants", () => {
  it("returns 0 for a leaf node", () => {
    const { childMap } = buildIssueTree([makeIssue("a")]);
    expect(countDescendants("a", childMap)).toBe(0);
  });

  it("returns direct child count for a single-level parent", () => {
    const { childMap } = buildIssueTree([
      makeIssue("p"),
      makeIssue("c1", "p"),
      makeIssue("c2", "p"),
    ]);
    expect(countDescendants("p", childMap)).toBe(2);
  });

  it("counts all descendants across multiple levels", () => {
    // P → C → G1, G2  (P has 3 total descendants: C, G1, G2)
    const { childMap } = buildIssueTree([
      makeIssue("p"),
      makeIssue("c", "p"),
      makeIssue("g1", "c"),
      makeIssue("g2", "c"),
    ]);
    expect(countDescendants("p", childMap)).toBe(3);
  });

  it("returns 0 for an id not in the childMap", () => {
    const { childMap } = buildIssueTree([makeIssue("a"), makeIssue("b")]);
    expect(countDescendants("nonexistent", childMap)).toBe(0);
  });
});

describe("filterIssueDescendants", () => {
  it("returns only children and deeper descendants of the requested root", () => {
    const root = makeIssue("root");
    const child = makeIssue("child", "root");
    const grandchild = makeIssue("grandchild", "child");
    const unrelatedParent = makeIssue("other");
    const unrelatedChild = makeIssue("other-child", "other");

    expect(filterIssueDescendants("root", [
      root,
      child,
      grandchild,
      unrelatedParent,
      unrelatedChild,
    ]).map((issue) => issue.id)).toEqual(["child", "grandchild"]);
  });

  it("handles stale broad issue-list responses without requiring the root in the list", () => {
    const child = makeIssue("child", "root");
    const grandchild = makeIssue("grandchild", "child");
    const globalIssue = makeIssue("global");

    expect(filterIssueDescendants("root", [
      globalIssue,
      child,
      grandchild,
    ]).map((issue) => issue.id)).toEqual(["child", "grandchild"]);
  });
});

describe("production tree metadata", () => {
  it("counts done descendants at every level and excludes cancelled work from done progress", () => {
    const progress = collectIssueTreeProgress([
      makeIssue("root"), { ...makeIssue("child", "root"), status: "done" },
      { ...makeIssue("grandchild", "child"), status: "cancelled" }, makeIssue("other"),
    ]);
    expect(progress.get("root")).toEqual({ done: 1, total: 2 });
    expect(progress.get("child")).toEqual({ done: 0, total: 1 });
    expect(progress.has("other")).toBe(false);
  });

  it("weakens only execution wrappers identified by structured origin metadata", () => {
    const wrapper = { parentId: "parent", originKind: "workflow_node", originFingerprint: "execute:2" };
    expect(isWorkflowExecutionWrapper(wrapper)).toBe(true);
    expect(isWorkflowExecutionWrapper({ ...wrapper, originFingerprint: "execute" })).toBe(true);
    expect(isWorkflowExecutionWrapper({ ...wrapper, originFingerprint: "execute_review:1" })).toBe(false);
    expect(isWorkflowExecutionWrapper({ ...wrapper, originFingerprint: "review:1" })).toBe(false);
    expect(isWorkflowExecutionWrapper({ ...wrapper, parentId: null })).toBe(false);
    expect(isWorkflowExecutionWrapper({ ...wrapper, originKind: "routine_execution" })).toBe(false);
  });

  it("recognizes an unmarked legacy wrapper only with a sole shared-origin descendant and no independent content", () => {
    const parent = { id: "parent", originId: "run", projectId: null, goalId: null };
    const step = {
      parentId: parent.id, originKind: "workflow_node", originFingerprint: null,
      originId: parent.originId, projectId: parent.projectId, goalId: parent.goalId,
    };
    expect(isWorkflowExecutionWrapper(step, parent)).toBe(true);
    expect(isWorkflowExecutionWrapper(step)).toBe(false);
    expect(isWorkflowExecutionWrapper({ ...step, description: "Review the release evidence" }, parent)).toBe(false);
    expect(isWorkflowExecutionWrapper({ ...step, originId: "another-run" }, parent)).toBe(false);
  });
});
