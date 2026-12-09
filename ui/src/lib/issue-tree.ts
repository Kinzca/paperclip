import type { Issue } from "@paperclipai/shared";

export interface IssueTree<T = Issue> {
  roots: T[];
  childMap: Map<string, T[]>;
}

/**
 * Builds a parent→children tree from a flat list of issues.
 *
 * - `roots` contains issues whose parent is absent from the list (or have no
 *   parent at all), so orphaned sub-tasks are always visible at root level.
 * - `childMap` maps each parent id to its direct children in list order.
 */
export function buildIssueTree<T extends Pick<Issue, "id" | "parentId">>(items: T[]): IssueTree<T> {
  const itemIds = new Set(items.map((i) => i.id));
  const roots = items.filter((i) => !i.parentId || !itemIds.has(i.parentId));
  const childMap = new Map<string, T[]>();
  for (const item of items) {
    if (item.parentId && itemIds.has(item.parentId)) {
      const arr = childMap.get(item.parentId) ?? [];
      arr.push(item);
      childMap.set(item.parentId, arr);
    }
  }
  return { roots, childMap };
}

/**
 * Returns the total number of descendants (all depths) of `id` in `childMap`.
 * Used to accurately label collapsed parent badges like "(3 sub-tasks)".
 */
export function countDescendants(id: string, childMap: Map<string, Issue[]>): number {
  const children = childMap.get(id) ?? [];
  return children.reduce((sum, c) => sum + 1 + countDescendants(c.id, childMap), 0);
}

/**
 * Filters a flat issue list to only descendants of `rootId`.
 *
 * This is intentionally useful even when the list contains unrelated issues:
 * stale servers may ignore newer descendant-scoped query params, and the UI
 * must still avoid rendering global issue data in a sub-issue panel.
 */
export function filterIssueDescendants(rootId: string, items: Issue[]): Issue[] {
  const childrenByParentId = new Map<string, Issue[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const siblings = childrenByParentId.get(item.parentId) ?? [];
    siblings.push(item);
    childrenByParentId.set(item.parentId, siblings);
  }

  const descendants: Issue[] = [];
  const seen = new Set<string>([rootId]);
  let frontier = [rootId];

  while (frontier.length > 0) {
    const nextFrontier: string[] = [];
    for (const parentId of frontier) {
      for (const child of childrenByParentId.get(parentId) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        descendants.push(child);
        nextFrontier.push(child.id);
      }
    }
    frontier = nextFrontier;
  }

  return descendants;
}

type WorkflowStepOrigin = Pick<Issue, "parentId" | "originFingerprint">
  & Partial<Pick<Issue, "originId" | "description" | "projectId" | "goalId" | "labelIds" | "blockedBy">>
  & { originKind?: string | null };

export function isWorkflowExecutionWrapper(
  issue: WorkflowStepOrigin,
  parentWithOnlyThisDescendant?: Pick<Issue, "id" | "originId" | "projectId" | "goalId"> | null,
): boolean {
  if (!issue.parentId || issue.originKind !== "workflow_node") return false;
  if (issue.originFingerprint) return /^execute(?::|$)/.test(issue.originFingerprint);

  // A legacy step without a fingerprint needs positive evidence of a shared
  // origin and no independent task content before it can be treated as a wrapper.
  const parent = parentWithOnlyThisDescendant;
  return Boolean(parent && issue.parentId === parent.id && issue.originId && issue.originId === parent.originId
    && issue.projectId === parent.projectId && issue.goalId === parent.goalId
    && !issue.description?.trim() && !issue.labelIds?.length && !issue.blockedBy?.length);
}

export function collectIssueTreeProgress(issues: Issue[]): Map<string, { done: number; total: number }> {
  const { roots, childMap } = buildIssueTree(issues);
  const progress = new Map<string, { done: number; total: number }>();

  function visit(issue: Issue) {
    const summary = { done: 0, total: 0 };
    for (const child of childMap.get(issue.id) ?? []) {
      const below = visit(child);
      summary.done += below.done + (child.status === "done" ? 1 : 0);
      summary.total += below.total + 1;
    }
    if (summary.total > 0) progress.set(issue.id, summary);
    return summary;
  }

  roots.forEach(visit);
  return progress;
}
