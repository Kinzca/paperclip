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
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SelectField } from "@/components/ui/select-field";
import { uiText, useUiLocale } from "@/i18n/ui";
import { invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { queryKeys } from "@/lib/queryKeys";

const skipLabels = {
  unfinished: "Some tasks are unfinished",
  active: "Running · protected",
  approval: "Waiting for approval or input",
  recovery: "Waiting for recovery",
  restricted: "Some tasks are unavailable",
} as const;

const scopes = {
  all: { label: "All cleanable", filters: { closeUnfinished: "cancelled" } },
  closed: { label: "Completed & cancelled", filters: { scope: "closed" } },
  unfinished: { label: "Blocked & stalled", filters: { scope: "unfinished", closeUnfinished: "cancelled" } },
  routines: { label: "Routine tasks", filters: { originKind: "routine_execution", closeUnfinished: "cancelled" } },
} as const satisfies Record<string, { label: string; filters: BulkArchiveFilters }>;

type Scope = keyof typeof scopes;

export function BulkTaskArchive({ companyId }: { companyId: string }) {
  useUiLocale();
  const client = useQueryClient();
  const archivedOptionId = useId();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<Scope>("all");
  const [projectFilters, setProjectFilters] = useState<Pick<BulkArchiveFilters, "projectId" | "includeArchived">>({});
  const filters = { ...projectFilters, ...scopes[scope].filters };
  const [selected, setSelected] = useState<string[]>([]);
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
  const taskCount = selection.reduce((count, group) => count + group.tasks.length, 0);
  const closeCount = selection.filter((group) => group.hasUnfinished).length;
  const result = archive.data;
  const error = undo.error ?? archive.error ?? (result ? null : groupsQuery.error);

  function changeFilters(next: typeof projectFilters) {
    setSelected([]);
    setProjectFilters(next);
  }

  function changeOpen(next: boolean) {
    if (pending) return;
    setOpen(next);
    if (next) return;
    setSelected([]);
    setScope("all");
    setProjectFilters({});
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
      <DialogContent className="flex max-h-(--sz-85dvh) flex-col sm:max-w-2xl"
        showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{uiText("Bulk archive tasks")}</DialogTitle>
          <DialogDescription>
            {result ? uiText("Archive complete") : uiText("Select task groups to archive.")}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-3 overflow-y-auto p-1" aria-busy={pending}>
          {error && <p className="text-sm text-destructive" role="alert">{uiText(error.message)}</p>}
          {result ? (
            <div className="space-y-2 rounded-md border bg-muted/20 p-4 text-sm" role="status">
              <p className="font-medium">{uiText("Archived {{groups}} groups · {{tasks}} tasks", {
                groups: result.archivedGroupIds.length, tasks: result.undo?.issueIds.length ?? 0,
              })}</p>
              {result.skippedGroupIds.length > 0 && <p className="text-muted-foreground">
                {uiText("Skipped {{count}} groups that changed before archiving.", { count: result.skippedGroupIds.length })}
              </p>}
              {restoredCount !== null && <p>{uiText("Restored {{count}} tasks", { count: restoredCount })}</p>}
            </div>
          ) : (
            <Tabs value={scope} onValueChange={(value) => {
              setScope(value as Scope);
              setSelected([]);
            }}>
              <TabsList aria-label={uiText("Archive scope")} className="h-auto w-full flex-wrap">
                {Object.entries(scopes).map(([value, { label }]) => (
                  <TabsTrigger key={value} value={value} disabled={pending}>{uiText(label)}</TabsTrigger>
                ))}
              </TabsList>
              <TabsContent value={scope} className="space-y-3">
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <SelectField aria-label={uiText("Project")} value={projectFilters.projectId ?? ""} disabled={pending}
                    onValueChange={(value) => changeFilters({ ...projectFilters, projectId: value || undefined })}
                    options={[
                      { value: "", label: uiText("All projects") },
                      { value: "none", label: uiText("No project") },
                      ...projects.filter((project) => projectFilters.includeArchived || !project.archivedAt).map((project) => ({
                        value: project.id,
                        label: project.archivedAt ? `${project.name} · ${uiText("Archived")}` : project.name,
                        group: project.archivedAt ? uiText("Archived projects") : undefined,
                      })),
                    ]} />
                  <div className="flex items-center gap-2">
                    <Checkbox id={archivedOptionId} checked={!!projectFilters.includeArchived} disabled={pending}
                      onCheckedChange={(checked) => {
                        const includeArchived = checked === true;
                        const projectIsArchived = projects.some((project) => project.id === projectFilters.projectId && project.archivedAt);
                        changeFilters({
                          includeArchived,
                          projectId: !includeArchived && projectIsArchived ? undefined : projectFilters.projectId,
                        });
                      }} />
                    <label className="cursor-pointer" htmlFor={archivedOptionId}>{uiText("Include archived projects")}</label>
                  </div>
                </div>
                {groupsQuery.isPending ? <p className="text-sm text-muted-foreground">{uiText("Loading…")}</p>
                  : !groupsQuery.isError && groups.length === 0 ? <p className="text-sm text-muted-foreground">
                    {uiText("No unarchived groups match these filters.")}
                  </p> : groups.length > 0 && (
                    <div className="divide-y rounded-md border">
                      <label className="flex items-center gap-3 bg-muted/30 p-3 text-sm font-medium">
                        <input type="checkbox" checked={allSelected} disabled={pending || eligible.length === 0}
                          onChange={() => setSelected(allSelected ? [] : eligible.map((group) => group.id))} />
                        {uiText("Select all eligible ({{count}})", { count: eligible.length })}
                      </label>
                      {groups.map((group) => (
                        <label key={group.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                          <input type="checkbox" disabled={pending || Boolean(group.reason)}
                            checked={!group.reason && selected.includes(group.id)}
                            onChange={(event) => setSelected((current) => event.target.checked
                              ? [...current, group.id] : current.filter((id) => id !== group.id))} />
                          <span className="min-w-0 flex-1 break-words">{group.identifier} {group.title}</span>
                          {(!group.reason || group.taskCount !== undefined) && (
                            <span className="text-xs text-muted-foreground">
                              {uiText("{{count}} tasks", { count: group.taskCount ?? group.tasks.length })}
                            </span>
                          )}
                          <Badge variant={group.reason ? "outline" : group.hasUnfinished ? "secondary" : "outline"}>
                            {uiText(group.reason ? skipLabels[group.reason] : group.hasUnfinished ? "Will close & archive" : "Archive directly")}
                          </Badge>
                        </label>
                      ))}
                    </div>
                  )}
              </TabsContent>
            </Tabs>
          )}
        </div>

        {!result && (taskCount > 10000 ? (
          <p role="alert" className="text-sm text-destructive">{uiText("Select fewer groups to archive up to 10000 tasks at once.")}</p>
        ) : closeCount > 0 && (
          <p className="text-sm text-muted-foreground">{uiText("{{closeCount}} groups will close · {{archiveCount}} archive directly", {
            closeCount, archiveCount: selection.length - closeCount,
          })}</p>
        ))}
        <DialogFooter className="flex-row items-center justify-between sm:justify-between">
          <Button variant="outline" disabled={pending} onClick={() => changeOpen(false)}>
            {uiText(result ? "Close" : "Cancel")}
          </Button>
          {result ? (
            result.undo && restoredCount === null && <Button disabled={pending}
              onClick={() => result.undo && undo.mutate(result.undo)}>{uiText("Undo archive")}</Button>
          ) : (
            <Button disabled={pending || selection.length === 0 || taskCount > 10000} onClick={() => archive.mutate(selection)}>
              {uiText(pending ? "Archiving…" : closeCount > 0
                ? "Close & archive ({{groups}} groups · {{tasks}} tasks)"
                : "Archive selected ({{groups}} groups · {{tasks}} tasks)", { groups: selection.length, tasks: taskCount })}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
