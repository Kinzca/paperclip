import type { ExecutiveProxyAttention } from "@paperclipai/shared";
import { uiText } from "@/i18n/ui";
import type { ReactNode } from "react";
import { Link } from "@/lib/router";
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
}

export function InboxActionCard({
  proxyHandling, proxyAttention, reason, actor, identifier, title, summary, detail, href, linkState, urgent, actions,
}: InboxActionCardProps) {
  return (
    <li className={cn(
      "flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center sm:justify-between",
      urgent && "border-destructive/40",
    )}>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className={cn(
            "rounded-md px-2 py-1 font-medium",
            urgent ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground",
          )}>{reason}</span>
          {(proxyHandling || proxyAttention?.handlingState === "escalated_to_board") && <span className={cn("rounded-md px-2 py-1 font-medium", proxyAttention?.handlingState === "escalated_to_board" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>
            {uiText(proxyAttention?.handlingState === "escalated_to_board" ? "Escalated to board" : "Proxy handling")}
            {proxyAttention?.proxyAttemptCount != null && ` · ${proxyAttention.proxyAttemptCount}/${proxyAttention.proxyMaxAttempts ?? "–"}`}
          </span>}
          {actor && <span className="text-muted-foreground">{actor}</span>}
        </div>
        <Link to={href} state={linkState} className="flex min-w-0 items-baseline gap-2 hover:underline">
          {identifier && <span className="shrink-0 font-mono text-xs text-muted-foreground">{identifier}</span>}
          <span className="truncate text-sm font-medium">{title}</span>
        </Link>
        {proxyAttention?.handlingState === "escalated_to_board" && proxyAttention.escalationReason && <p className="text-sm text-destructive">{uiText("Escalation reason")}: {uiText(proxyAttention.escalationReason)}</p>}
        {summary && <p className="truncate text-sm text-muted-foreground" title={summary}>{summary}</p>}
        {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </li>
  );
}
