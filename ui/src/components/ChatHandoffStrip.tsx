import { useId, useState } from "react";
import { AlertCircle, Check, ChevronDown, ChevronUp, PanelsTopLeft } from "lucide-react";
import type { ChatHandoffTaskSummary } from "@paperclipai/shared";
import { uiText, useUiLocale } from "@/i18n/ui";
import { Button } from "./ui/button";

export function handoffIsBlocked(task: ChatHandoffTaskSummary) {
  return task.status === "blocked" || Boolean(task.proxyAttention && task.proxyAttention.handlingState !== "proxy_handling");
}

export function handoffLiveCount(task: ChatHandoffTaskSummary) {
  return Number(task.isLive) + task.liveDescendantCount;
}

export function handoffIsActive(task: ChatHandoffTaskSummary) {
  return task.status !== "done" && task.status !== "cancelled" || handoffLiveCount(task) > 0;
}

export function ChatHandoffStrip({ handoffs, archivableIds, accepting, error, onAccept, onOpen }: {
  handoffs: ChatHandoffTaskSummary[];
  archivableIds: string[];
  accepting: boolean;
  error?: Error | null;
  onAccept: (ids: string[]) => void;
  onOpen: (id?: string) => void;
}) {
  useUiLocale();
  const chipsId = useId();
  const [expanded, setExpanded] = useState<boolean>();
  const total = handoffs.length;
  if (!total) return null;
  const done = handoffs.filter(task => task.status === "done").length;
  const blocked = handoffs.filter(handoffIsBlocked).length;
  const live = handoffs.reduce((count, task) => count + handoffLiveCount(task), 0);
  const active = handoffs.some(handoffIsActive);
  const showChips = expanded ?? (total <= 8 || active || blocked > 0);
  const state = blocked ? "blocked" : live ? "live" : done === total ? "done" : "idle";
  const label = uiText(
    blocked ? "Blocked · {{done}}/{{total}} completed · {{blocked}} blocked"
      : live ? "In progress · {{done}}/{{total}} completed · {{live}} running"
      : done === total ? "All delivered · {{done}}/{{total}} complete"
      : active ? "Pending · {{done}}/{{total}} completed"
      : "{{done}}/{{total}} completed",
    { done, total, blocked, live },
  );
  return (
    <section aria-label={uiText("Handoff progress")} className="chat-handoff-strip shrink-0 border-b border-border px-4 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="chat-handoff-state flex min-w-0 items-center gap-1.5 rounded-full bg-muted px-2 py-1 text-xs font-medium" data-state={state}>
          <HandoffIcon state={state} />{label}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {archivableIds.length > 0 && <Button size="xs" variant="outline" disabled={accepting} onClick={() => onAccept(archivableIds)}>{uiText("Accept & archive all")}</Button>}
          <Button size="icon-xs" variant="ghost" aria-label={uiText("Toggle handoff tracks")} aria-expanded={showChips} aria-controls={chipsId} onClick={() => setExpanded(!showChips)}>
            {showChips ? <ChevronUp /> : <ChevronDown />}
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={uiText("Outputs & tasks")} title={uiText("Outputs & tasks")} onClick={() => onOpen()}>
            <PanelsTopLeft />
          </Button>
        </div>
      </div>
      <div role="progressbar" aria-label={uiText("Handoff progress")} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
        <div className="chat-handoff-progress h-full origin-left rounded-full" style={{ transform: `scaleX(${done / total})` }} />
      </div>
      <div id={chipsId} hidden={!showChips}>
        {showChips && <div className="flex gap-1.5 overflow-x-auto pt-2">
          {handoffs.map(task => {
            const status = handoffIsBlocked(task) ? "blocked" : handoffLiveCount(task) ? "live" : task.status === "done" ? "done" : "idle";
            return <button type="button" key={task.issueId} onClick={() => onOpen(task.issueId)}
              title={task.title} className="chat-handoff-state flex max-w-56 shrink-0 items-center gap-1.5 rounded-full bg-muted px-2 py-1 text-xs hover:bg-accent" data-state={status}>
              <HandoffIcon state={status} />
              <span className="truncate text-foreground">{task.title}</span>
              {task.subtaskTotalCount > 0 && <span className="shrink-0 font-mono">{task.subtaskDoneCount}/{task.subtaskTotalCount}</span>}
            </button>;
          })}
        </div>}
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-destructive">{error.message}</p>}
    </section>
  );
}

function HandoffIcon({ state }: { state: "blocked" | "live" | "done" | "idle" }) {
  if (state === "done") return <Check aria-hidden className="size-3 shrink-0" />;
  if (state === "blocked") return <AlertCircle aria-hidden className="size-3 shrink-0" />;
  return <span aria-hidden className={`size-1.5 shrink-0 rounded-full bg-current ${state === "live" ? "motion-safe:animate-pulse" : ""}`} />;
}
