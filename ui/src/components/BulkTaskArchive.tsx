import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive } from "lucide-react";
import type { BulkArchiveFilters, BulkArchiveGroup, InboxArchiveUndo } from "@paperclipai/shared";
import { issuesApi } from "@/api/issues";
import { projectsApi } from "@/api/projects";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { uiText, useUiLocale } from "@/i18n/ui";
import { invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { queryKeys } from "@/lib/queryKeys";

const skipLabels = {
  unfinished: "Some tasks are unfinished",
  active: "Execution is active",
  approval: "Waiting for approval or input",
  recovery: "Waiting for recovery",
  restricted: "Some tasks are unavailable",
} as const;

export function BulkTaskArchive({ companyId }: { companyId: string }) {
  useUiLocale();
  const client = useQueryClient();
  const archivedOptionId = useId();
  const [open, setOpen] = useState(false);
  const [filters, setFilters] = useState<BulkArchiveFilters>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<BulkArchiveGroup[] | null>(null);
  const [restoredCount, setRestoredCount] = useState<number | null>(null);
  const { data: projects = [] } = useQuery({
    queryKey: queryKeys.projects.list(companyId, { includeArchived: true }),
    queryFn: () => projectsApi.list(companyId, { includeArchived: true }),
    enabled: open,
  });
  const groupsQuery = useQuery({
    queryKey: ["bulk-archive", companyId, filters],
    queryFn: () => issuesApi.listBulkArchiveGroups(companyId, filters),
    enabled: open,
    refetchOnWindowFocus: false,
  });
  const refresh = async (issueIds: string[]) => {
    await Promise.all([
      invalidateInboxIssueQueries(client, companyId),
      client.invalidateQueries({ queryKey: ["archived-chats", companyId] }),
      client.invalidateQueries({ queryKey: ["bulk-archive", companyId] }),
      ...issueIds.map((id) => client.invalidateQueries({ queryKey: queryKeys.issues.detail(id) })),
    ]);
  };
  const archive = useMutation({
    mutationFn: (groups: BulkArchiveGroup[]) => issuesApi.archiveBulkGroups(companyId, filters,
      groups.map(({ id, tasks }) => ({ id, taskIds: tasks.map((task) => task.id) }))),
    onSuccess: (result) => refresh(result.undo?.issueIds ?? []),
  });
  const undo = useMutation({
    mutationFn: async (batch: InboxArchiveUndo) => {
      const result = await issuesApi.unarchiveFromInbox(batch.issueIds[0], batch);
      return "restoredIssueIds" in result ? result.restoredIssueIds ?? [] : [];
    },
    onSuccess: (ids) => {
      setRestoredCount(ids.length);
      return refresh(ids);
    },
  });
  const pending = archive.isPending || undo.isPending;
  const groups = groupsQuery.data ?? [];
  const eligible = groups.filter((group) => !group.reason);
  const selection = eligible.filter((group) => selected.includes(group.id));
  const allSelected = eligible.length > 0 && selection.length === eligible.length;
  const previewCount = preview?.reduce((count, group) => count + group.tasks.length, 0) ?? 0;
  const skipped = groups.length - eligible.length;
  const result = archive.data;
  const error = undo.error ?? archive.error ?? (preview ? null : groupsQuery.error);

  function changeFilters(next: BulkArchiveFilters) {
    setSelected([]);
    setFilters(next);
  }

  function changeOpen(next: boolean) {
    if (pending) return;
    setOpen(next);
    if (next) return;
    setSelected([]);
    setPreview(null);
    setRestoredCount(null);
    archive.reset();
    undo.reset();
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label={uiText("Bulk archive tasks")}>
          <Archive className="size-4" />
          <span className="hidden sm:inline">{uiText("Bulk archive")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl"
        showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{uiText("Bulk archive tasks")}</DialogTitle>
          <DialogDescription>
            {result ? uiText("Archive complete")
              : preview ? uiText("Review the exact tasks that will be archived.")
              : filters.closeUnfinished ? uiText("Select task groups to close and archive.")
                : uiText("Select completed or cancelled task groups. Every task in a group must be closed.")}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-4 overflow-y-auto p-1">
          {error && <p className="text-sm text-destructive" role="alert">{uiText(error.message)}</p>}
          {result ? (
            <div className="space-y-2 rounded-md border bg-muted/20 p-4 text-sm" role="status">
              <p className="font-medium">{uiText("Archived {{groups}} groups · {{tasks}} tasks", {
                groups: result.archivedGroupIds.length, tasks: result.undo?.issueIds.length ?? 0,
              })}</p>
              {result.skippedGroupIds.length > 0 && <p className="text-muted-foreground">
                {uiText("Skipped {{count}} groups that changed after the preview.", { count: result.skippedGroupIds.length })}
              </p>}
              {restoredCount !== null && <p>{uiText("Restored {{count}} tasks", { count: restoredCount })}</p>}
            </div>
          ) : preview ? (
            <>
              {previewCount > 10000 && <p role="alert" className="text-sm text-destructive">
                {uiText("Select fewer groups to archive up to 10000 tasks at once.")}
              </p>}
              <ul className="divide-y rounded-md border">
                {preview.map((group) => (
                  <li key={group.id} className="space-y-2 p-3">
                    <p className="text-sm font-medium">
                      {group.identifier} {group.title}
                      {!group.tasks.some((task) => task.id === group.id) && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">{uiText("Already archived")}</span>
                      )}
                    </p>
                    <ul className="space-y-1 pl-4 text-sm text-muted-foreground">
                      {group.tasks.filter((task) => task.id !== group.id)
                        .map((task) => <li key={task.id}>{task.identifier} {task.title}</li>)}
                    </ul>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5 text-sm">
                  <span className="block font-medium">{uiText("Project")}</span>
                  <SelectField aria-label={uiText("Project")} value={filters.projectId ?? ""}
                    onValueChange={(value) => changeFilters({ ...filters, projectId: value || undefined })}
                    options={[
                      { value: "", label: uiText("All projects") },
                      { value: "none", label: uiText("No project") },
                      ...projects.filter((project) => filters.includeArchived || !project.archivedAt).map((project) => ({
                        value: project.id,
                        label: project.archivedAt ? `${project.name} · ${uiText("Archived")}` : project.name,
                        group: project.archivedAt ? uiText("Archived projects") : undefined,
                      })),
                    ]} />
                </div>
                <div className="space-y-1.5 text-sm">
                  <span className="block font-medium">{uiText("Status")}</span>
                  <SelectField aria-label={uiText("Status")} value={filters.status ?? ""}
                    onValueChange={(value) => changeFilters({
                      ...filters, status: value === "done" || value === "cancelled" ? value : undefined,
                    })}
                    options={[
                      { value: "", label: uiText("Completed and cancelled") },
                      { value: "done", label: uiText("Completed") },
                      { value: "cancelled", label: uiText("Cancelled") },
                    ]} />
                </div>
              </div>
              <div className="flex items-center gap-2 text-sm">
                <Checkbox id={archivedOptionId} checked={!!filters.includeArchived} onCheckedChange={(checked) => {
                  const includeArchived = checked === true;
                  const projectIsArchived = projects.some((project) => project.id === filters.projectId && project.archivedAt);
                  changeFilters({
                    ...filters, includeArchived, projectId: !includeArchived && projectIsArchived ? undefined : filters.projectId,
                  });
                }} />
                <label className="cursor-pointer" htmlFor={archivedOptionId}>{uiText("Include archived projects")}</label>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={filters.closeUnfinished === "cancelled"} onCheckedChange={(checked) =>
                  changeFilters({ ...filters, closeUnfinished: checked === true ? "cancelled" : undefined })} />
                {uiText("Include unfinished tasks")}
              </label>
              {groupsQuery.isPending ? <p className="text-sm text-muted-foreground">{uiText("Loading…")}</p>
                : !groupsQuery.isError && groups.length === 0 ? <p className="text-sm text-muted-foreground">
                  {uiText("No unarchived groups match these filters.")}
                </p> : groups.length > 0 && (
                  <div className="divide-y rounded-md border">
                    <label className="flex items-center gap-3 bg-muted/30 p-3 text-sm font-medium">
                      <input type="checkbox" checked={allSelected} disabled={eligible.length === 0}
                        onChange={() => setSelected(allSelected ? [] : eligible.map((group) => group.id))} />
                      {uiText("Select all eligible groups")}
                    </label>
                    {groups.map((group) => (
                      <label key={group.id} className="flex items-start gap-3 p-3 text-sm">
                        <input type="checkbox" className="mt-0.5" disabled={Boolean(group.reason)}
                          checked={!group.reason && selected.includes(group.id)}
                          onChange={(event) => setSelected(event.target.checked
                            ? [...selected, group.id] : selected.filter((id) => id !== group.id))} />
                        <span className="min-w-0">
                          <span className="block break-words">{group.identifier} {group.title}</span>
                          <span className="block text-xs text-muted-foreground">
                            {group.reason ? uiText(skipLabels[group.reason]) : uiText("{{count}} tasks", { count: group.tasks.length })}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              {skipped > 0 && <p className="text-xs text-muted-foreground">
                {uiText("{{count}} groups will be skipped.", { count: skipped })}
              </p>}
            </>
          )}
        </div>

        <DialogFooter>
          {result ? (
            <>
              <Button variant="outline" disabled={pending} onClick={() => changeOpen(false)}>{uiText("Close")}</Button>
              {result.undo && restoredCount === null && <Button disabled={pending}
                onClick={() => result.undo && undo.mutate(result.undo)}>{uiText("Undo archive")}</Button>}
            </>
          ) : preview ? (
            <>
              <Button variant="outline" disabled={pending} onClick={() => {
                setPreview(null);
                archive.reset();
              }}>{uiText("Back")}</Button>
              <Button disabled={pending || previewCount > 10000} onClick={() => archive.mutate(preview)}>
                {pending ? uiText("Archiving…") : filters.closeUnfinished ? uiText("Close & archive tasks") : uiText("Archive {{count}} tasks", { count: previewCount })}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => changeOpen(false)}>{uiText("Cancel")}</Button>
              <Button disabled={selection.length === 0} onClick={() => setPreview(selection)}>
                {uiText("Review {{count}} groups", { count: selection.length })}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
