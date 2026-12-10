import type { ExecutiveProxyAttention } from "@paperclipai/shared";
import { uiText } from "@/i18n/ui";
import type { ReactNode } from "react";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface InboxActionCardProps {
  proxyHandling?: boolean;
  proxyAttention?: ExecutiveProxyAttention | null;
  reason: string;
  actor?: string | null;
  identifier?: string | null;
  title: string;
  summary?: string | null;
  detail?: string | null;
  href: string;
  linkState?: unknown;
  urgent?: boolean;
  actions?: ReactNode;
  status?: string;
  isLive?: boolean;
  onCloseAndArchive?: () => void;
  actionPending?: boolean;
}

export function InboxActionCard({
  proxyHandling, proxyAttention, reason, actor, identifier, title, summary, detail, href, linkState, urgent, actions, status, isLive = false, onCloseAndArchive, actionPending,
}: InboxActionCardProps) {
  const closeAndArchive = onCloseAndArchive && !isLive
    && (status === "blocked" || status === "in_progress" || status === "in_review");
  return (
    <li className={cn(
      "inbox-action-card tabular-nums flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center sm:justify-between",
      urgent && "border-destructive/40",
    )}>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className={cn(
            "semantic-pill rounded-full px-2 py-1 font-medium",
            urgent ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground",
          )}>{reason}</span>
          {(proxyHandling || proxyAttention?.handlingState === "escalated_to_board") && <span className={cn("semantic-pill rounded-full px-2 py-1 font-medium", proxyAttention?.handlingState === "escalated_to_board" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>
            {uiText(proxyAttention?.handlingState === "escalated_to_board" ? "Escalated to board" : "Proxy handling")}
            {proxyAttention?.proxyAttemptCount != null && ` · ${proxyAttention.proxyAttemptCount}/${proxyAttention.proxyMaxAttempts ?? "–"}`}
          </span>}
          {status === "in_progress" && !isLive && (
            <span className="semantic-pill rounded-full bg-muted px-2 py-1 text-muted-foreground">{uiText("Idle / Stalled")}</span>
          )}
          {actor && <span className="text-muted-foreground">{actor}</span>}
        </div>
        <Link to={href} state={linkState} className="flex min-w-0 items-baseline gap-2 hover:underline">
          {identifier && <span className="shrink-0 font-mono tabular-nums text-xs text-muted-foreground">{identifier}</span>}
          <span className="truncate text-sm font-medium">{title}</span>
        </Link>
        {proxyAttention?.handlingState === "escalated_to_board" && proxyAttention.escalationReason && <p className="text-sm text-destructive">{uiText("Escalation reason")}: {uiText(proxyAttention.escalationReason)}</p>}
        {summary && <p className="truncate text-sm text-muted-foreground" title={summary}>{summary}</p>}
        {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
      </div>
      {(actions || closeAndArchive) && <div className="flex shrink-0 flex-wrap items-center gap-2">
        {actions}
        {closeAndArchive && <Button size="sm" variant="outline" disabled={actionPending} onClick={onCloseAndArchive}>
          {uiText("Close & archive")}
        </Button>}
      </div>}
    </li>
  );
}
