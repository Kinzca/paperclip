import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ListChecks } from "lucide-react";
import type { ArchiveSelectionTask, InboxArchiveUndo, Issue } from "@paperclipai/shared";
import { issuesApi } from "@/api/issues";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { uiText } from "@/i18n/ui";
import { invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { buildIssueTree } from "@/lib/issue-tree";
import { queryKeys } from "@/lib/queryKeys";
import { prepareTaskArchive, stopTaskForArchive, type TaskArchivePreparation } from "@/lib/task-archive";

const reasonLabels = {
  unfinished: "Task is not closed",
  active: "Execution is active",
  approval: "Waiting for approval or input",
  recovery: "Waiting for recovery",
  restricted: "Some tasks are unavailable",
  descendants: "Some subtasks will stay in the list",
  archived: "Already archived",
} as const;

type SelectionRow = Pick<Issue, "id" | "parentId" | "identifier" | "title">;
type PreviewTask = ArchiveSelectionTask & { depth: number };
type StopPlan = { preparation: TaskArchivePreparation; taskIds: string[]; retainedIds: string[] };

async function prepareStops(companyId: string, tasks: PreviewTask[]) {
  const candidates = tasks.filter((task) => task.reason && !["archived", "restricted"].includes(task.reason));
  const plans: StopPlan[] = [];
  const blocked = new Map<string, string>();
  if (candidates.length === 0) return { plans, blocked };

  const selected = new Set(tasks.filter((task) => !["archived", "restricted"].includes(task.reason ?? "")).map((task) => task.id));
  const descendants = await issuesApi.previewArchiveSelection(companyId, [...selected], true);
  const archived = new Set(descendants.filter((task) => task.reason === "archived").map((task) => task.id));
  const planned = new Set<string>();
  for (const task of candidates) {
    if (planned.has(task.id)) continue;
    try {
      const preparation = await prepareTaskArchive(task.id, selected, archived);
      if (preparation.task.conversationAgentId) throw new Error("Use the conversation’s archive action.");
      const ids = preparation.tree.issues.map(({ id }) => id);
      const taskIds = ids.filter((id) => selected.has(id));
      if (taskIds.some((id) => planned.has(id))) throw new Error("Stopping would affect tasks outside the selection.");
      plans.push({ preparation, taskIds, retainedIds: ids.filter((id) => !selected.has(id)) });
      for (const id of taskIds) planned.add(id);
    } catch (error) {
      blocked.set(task.id, error instanceof Error ? error.message : "Unable to prepare task stop.");
    }
  }
  return { plans, blocked };
}

function markAncestors(id: string, parents: Map<string, string | null>, target: Set<string>) {
  let parent = parents.get(id);
  while (parent && !target.has(parent)) {
    target.add(parent);
    parent = parents.get(parent);
  }
}

export function useTaskArchiveSelection(companyId: string | null, currentIssues: Issue[], filteredIssues: Issue[]) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(false);
  const [selected, setSelected] = useState<Map<string, SelectionRow>>(() => new Map());
  const [family, setFamily] = useState<Map<string, string | null>>(() => new Map());
  const [preview, setPreview] = useState<PreviewTask[] | null>(null);
  const [stopPreview, setStopPreview] = useState<Awaited<ReturnType<typeof prepareStops>> | null>(null);
  const [restored, setRestored] = useState<number | null>(null);
  const parents = useMemo(() => {
    const links = new Map(family);
    for (const row of selected.values()) links.set(row.id, row.parentId);
    for (const row of currentIssues) links.set(row.id, row.parentId);
    for (const row of filteredIssues) links.set(row.id, row.parentId);
    return links;
  }, [family, selected, currentIssues, filteredIssues]);
  const partialParents = useMemo(() => {
    const partial = new Set<string>();
    for (const id of selected.keys()) markAncestors(id, parents, partial);
    return partial;
  }, [selected, parents]);
  const clear = () => { setSelected(new Map()); setFamily(new Map()); };
  const expand = useMutation({
    mutationFn: (id: string) => issuesApi.previewArchiveSelection(companyId!, [id], true),
    onSuccess: (tasks) => {
      setFamily((current) => new Map([...current, ...tasks.map((task) => [task.id, task.parentId] as const)]));
      setSelected((current) => {
        const next = new Map(current);
        for (const task of tasks) if (task.reason !== "archived") next.set(task.id, task);
        return next;
      });
    },
  });
  const readPreview = useMutation({
    mutationFn: (ids: string[]) => issuesApi.previewArchiveSelection(companyId!, ids),
    onSuccess: async (tasks) => {
      const byId = new Map(tasks.map((task) => [task.id, task]));
      const { roots, childMap } = buildIssueTree<ArchiveSelectionTask>(
        [...selected.values()].map((row) => byId.get(row.id) ?? { ...row, reason: "restricted" }),
      );
      const ordered: PreviewTask[] = [];
      const stack = roots.map((task) => ({ ...task, depth: 0 })).reverse();
      while (stack.length > 0) {
        const task = stack.pop()!;
        ordered.push(task);
        const children = childMap.get(task.id) ?? [];
        for (let i = children.length - 1; i >= 0; i--) {
          stack.push({ ...children[i], depth: task.depth + 1 });
        }
      }
      setPreview(ordered);
      setStopPreview(null);
      try {
        setStopPreview(await prepareStops(companyId!, ordered));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unable to prepare task stop.";
        setStopPreview({ plans: [], blocked: new Map(ordered.filter(({ reason }) => reason).map(({ id }) => [id, message])) });
      }
    },
  });
  const refresh = (ids: string[]) => Promise.all([
    invalidateInboxIssueQueries(client, companyId!),
    client.invalidateQueries({ queryKey: ["archived-chats", companyId] }),
    client.invalidateQueries({ queryKey: ["bulk-archive", companyId] }),
    ...ids.map((id) => client.invalidateQueries({ queryKey: queryKeys.issues.detail(id) })),
  ]);
  const archive = useMutation({
    mutationFn: async ({ tasks, plans, closeUnfinished }: { tasks: PreviewTask[]; plans: StopPlan[]; closeUnfinished?: "cancelled" }) => {
      if (closeUnfinished) {
        const roots = new Map(tasks.map(({ id, parentId }) => [id, parentId]));
        const members = await issuesApi.previewArchiveSelection(companyId!, [...roots.keys()], true, closeUnfinished);
        tasks = members.filter(({ reason }) => reason !== "archived").map((task) => ({
          ...task, parentId: roots.has(task.id) ? roots.get(task.id)! : task.parentId, depth: 0,
        }));
        setPreview(tasks);
      }
      const stopped = new Set<string>();
      const failures = new Map<string, string>();
      const holds: string[] = [];
      for (const plan of plans) {
        try {
          const holdId = await stopTaskForArchive(plan.preparation, plan.retainedIds);
          if (holdId) holds.push(holdId);
          for (const id of plan.taskIds) stopped.add(id);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Task stop was not confirmed.";
          for (const id of plan.taskIds) failures.set(id, message);
        }
      }
      const eligible = tasks.filter((task) => !failures.has(task.id) && (closeUnfinished || !task.reason || stopped.has(task.id)));
      let outcome = { archivedIssueIds: [] as string[], skippedIssueIds: [] as string[], undo: null as InboxArchiveUndo | null };
      let archiveError: string | null = null;
      if (eligible.length > 0) {
        try {
          outcome = await issuesApi.archiveSelectedIssues(companyId!,
            eligible.map(({ id, parentId }) => ({ id, parentId })), holds, undefined, closeUnfinished);
        } catch (error) {
          archiveError = error instanceof Error ? error.message : "Archive result could not be confirmed.";
        }
      }
      return { ...outcome, stopped, failures, archiveError };
    },
    onSuccess: async (result) => {
      setSelected((current) => {
        const next = new Map(current);
        for (const id of result.archivedIssueIds) next.delete(id);
        return next;
      });
      await refresh([...new Set([...result.archivedIssueIds, ...result.stopped, ...result.failures.keys()])]);
    },
  });
  const undo = useMutation({
    mutationFn: async (batch: InboxArchiveUndo) => {
      const result = await issuesApi.unarchiveFromInbox(batch.issueIds[0], batch);
      return "restoredIssueIds" in result ? result.restoredIssueIds ?? [] : [];
    },
    onSuccess: async (ids) => { setRestored(ids.length); await refresh(ids); },
  });
  const busy = expand.isPending || readPreview.isPending || archive.isPending || undo.isPending;
  const outsideCount = selected.size - filteredIssues.filter((issue) => selected.has(issue.id)).length;
  const eligible = preview?.filter((task) => !task.reason) ?? [];
  const stopPlans = stopPreview?.plans ?? [];
  const stoppingIds = new Set(stopPlans.flatMap((plan) => plan.taskIds));
  const stoppedAndDirectCount = (preview ?? []).filter((task) => !task.reason || stoppingIds.has(task.id)).length;
  const result = archive.data;

  function setChecked(issue: SelectionRow, checked: boolean) {
    if (checked) {
      expand.mutate(issue.id);
      return;
    }
    setSelected((current) => {
      const next = new Map(current);
      const excluded = new Set([issue.id]);
      markAncestors(issue.id, parents, excluded);
      for (const id of current.keys()) {
        const ancestors = new Set<string>();
        markAncestors(id, parents, ancestors);
        if (excluded.has(id) || ancestors.has(issue.id)) next.delete(id);
      }
      return next;
    });
  }

  function closePreview() {
    if (busy) return;
    setPreview(null);
    setStopPreview(null);
    setRestored(null);
    archive.reset();
    undo.reset();
  }

  const error = expand.error ?? readPreview.error;
  return {
    enabled,
    button: (
      <Button variant={enabled ? "secondary" : "outline"} size="sm" aria-pressed={enabled} disabled={busy}
        aria-label={uiText("Select tasks")} onClick={() => {
          if (enabled) clear();
          setEnabled(!enabled);
          expand.reset();
          readPreview.reset();
        }}>
        <ListChecks className="size-4" />
        <span className="hidden sm:inline">{uiText(enabled ? "Exit selection" : "Select tasks")}</span>
      </Button>
    ),
    checkbox(issue: SelectionRow) {
      return enabled && <Checkbox
        className="after:absolute after:left-1/2 after:top-1/2 after:hidden after:h-px after:w-2 after:-translate-x-1/2 after:bg-current data-[state=indeterminate]:after:block [&[data-state=indeterminate]_svg]:hidden"
        checked={selected.has(issue.id) ? true : partialParents.has(issue.id) ? "indeterminate" : false}
        disabled={busy}
        aria-label={uiText("Select task {{task}}", { task: issue.identifier ?? issue.title })}
        onCheckedChange={(checked) => setChecked(issue, checked === true)}
      />;
    },
    controls: enabled && (
      <>
        <div className="sticky bottom-3 z-20 mt-3 flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 shadow-lg">
          <div className="mr-auto text-sm" role="status">
            <span className="font-medium">{uiText("{{count}} tasks selected", { count: selected.size })}</span>
            {outsideCount > 0 && <span className="ml-2 text-muted-foreground">
              {uiText("{{count}} outside this list", { count: outsideCount })}
            </span>}
          </div>
          <Button size="sm" variant="ghost" disabled={busy || filteredIssues.length === 0}
            onClick={() => setSelected((current) => new Map([...current, ...filteredIssues.map((row) => [row.id, row] as const)]))}>
            {uiText("Select this list")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy || selected.size === 0} onClick={clear}>{uiText("Clear selection")}</Button>
          <Button size="sm" variant="outline" disabled={busy || selected.size === 0 || selected.size > 10000}
            onClick={() => {
              const tasks = [...selected.values()].map((row) => ({ ...row, reason: null, depth: 0 }));
              setPreview(tasks);
              archive.mutate({ tasks, plans: [], closeUnfinished: "cancelled" });
            }}>
            {uiText("Close & archive tasks")}
          </Button>
          <Button size="sm" disabled={busy || selected.size === 0 || selected.size > 10000}
            onClick={() => readPreview.mutate([...selected.keys()])}>
            {readPreview.isPending ? uiText("Loading…") : uiText("Preview archive selection")}
          </Button>
          {error && <p className="basis-full text-sm text-destructive" role="alert">{uiText(error.message)}</p>}
          {selected.size > 10000 && <p className="basis-full text-sm text-destructive" role="alert">
            {uiText("Select fewer groups to archive up to 10000 tasks at once.")}
          </p>}
        </div>
        <Dialog open={preview !== null} onOpenChange={(open) => { if (!open) closePreview(); }}>
          <DialogContent className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl" showCloseButton={!busy}>
            <DialogHeader>
              <DialogTitle>{uiText(result ? "Archive complete" : "Preview archive selection")}</DialogTitle>
              <DialogDescription>
                {result
                  ? uiText("{{archived}} archived · {{skipped}} skipped", {
                    archived: result.archivedIssueIds.length, skipped: (preview?.length ?? 0) - result.archivedIssueIds.length,
                  })
                  : readPreview.isPending ? uiText("Checking which selected tasks can be stopped…")
                    : stopPlans.length > 0 ? uiText("Selected work will be stopped before archiving. Undo only restores visibility.")
                      : uiText("{{eligible}} will be archived · {{skipped}} will be skipped", {
                        eligible: eligible.length, skipped: (preview?.length ?? 0) - eligible.length,
                      })}
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 space-y-2 overflow-y-auto p-1">
              {(archive.error || undo.error || result?.archiveError) && <p role="alert" className="text-sm text-destructive">
                {uiText(undo.error?.message ?? archive.error?.message ?? result?.archiveError ?? "")}
              </p>}
              {restored !== null && <p role="status" className="rounded-md border p-3 text-sm">
                {uiText("Restored {{count}} tasks", { count: restored })}
              </p>}
              <ul className="divide-y rounded-md border">
                {preview?.map((task) => {
                  const didArchive = result?.archivedIssueIds.includes(task.id);
                  const obstacle = result?.failures.get(task.id) ?? (!result ? stopPreview?.blocked.get(task.id) : undefined);
                  const reason = didArchive ? uiText("Archived")
                    : result?.failures.has(task.id) ? uiText("Task stop was not confirmed.")
                      : result?.stopped.has(task.id) ? uiText("Stopped · archive not confirmed")
                        : !result && task.reason && stoppingIds.has(task.id) ? uiText("Will stop and archive")
                          : task.reason ? uiText(reasonLabels[task.reason])
                            : uiText(result ? "Task changed after preview" : "Will be archived");
                  return <li key={task.id} className="flex items-start justify-between gap-3 p-3 text-sm">
                    <span className="min-w-0 break-words" style={{ paddingInlineStart: Math.min(task.depth, 4) * 16 }}>
                      {task.identifier} {task.title}
                    </span>
                    <span className="max-w-48 shrink-0 text-right text-xs text-muted-foreground">
                      {reason}{obstacle && <span className="mt-1 block">{uiText(obstacle)}</span>}
                    </span>
                  </li>;
                })}
              </ul>
            </div>
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={closePreview}>{uiText(result ? "Close" : "Back")}</Button>
              {result ? result.undo && restored === null && (
                <Button disabled={busy} onClick={() => result.undo && undo.mutate(result.undo)}>{uiText("Undo archive")}</Button>
              ) : stopPlans.length > 0 ? <>
                {eligible.length > 0 && <Button variant="outline" disabled={busy}
                  onClick={() => archive.mutate({ tasks: eligible, plans: [] })}>
                  {uiText("Only archive closed tasks")}
                </Button>}
                <Button disabled={busy} onClick={() => archive.mutate({ tasks: preview ?? [], plans: stopPlans })}>
                  {busy ? uiText("Archiving…") : uiText("Stop and archive up to {{count}} tasks", { count: stoppedAndDirectCount })}
                </Button>
              </> : <Button disabled={busy || eligible.length === 0} onClick={() => archive.mutate({ tasks: eligible, plans: [] })}>
                {busy ? uiText("Archiving…") : uiText("Archive {{count}} tasks", { count: eligible.length })}
              </Button>}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    ),
  };
}
