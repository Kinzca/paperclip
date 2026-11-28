import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import type { Issue } from "@paperclipai/shared";
import { Button } from "@/components/ui/button";
import { uiText } from "@/i18n/ui";

export function TaskTreeToggle({ issues, collapsedParents, onChange }: {
  issues: Issue[];
  collapsedParents: string[];
  onChange: (ids: string[]) => void;
}) {
  const visibleIds = new Set(issues.map(({ id }) => id));
  const parents = new Set(issues.flatMap(({ parentId }) => parentId && visibleIds.has(parentId) ? [parentId] : []));
  const collapsed = new Set(collapsedParents);
  const allCollapsed = [...parents].every((id) => collapsed.has(id));
  const label = uiText(allCollapsed && parents.size ? "Expand all sub-tasks" : "Collapse all sub-tasks");
  const Icon = allCollapsed && parents.size ? ChevronsUpDown : ChevronsDownUp;
  return (
    <Button type="button" variant="outline" size="icon" className="h-8 w-8 shrink-0"
      aria-label={label} title={label} disabled={parents.size === 0}
      onClick={() => onChange(allCollapsed
        ? collapsedParents.filter((id) => !parents.has(id))
        : [...new Set([...collapsedParents, ...parents])])}>
      <Icon className="size-3.5" aria-hidden />
    </Button>
  );
}
