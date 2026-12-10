import { useCompany } from "../context/CompanyContext";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Issue } from "@paperclipai/shared";
import { accessApi } from "../api/access";
import { ApiError } from "../api/client";
import { inboxDismissalsApi } from "../api/inboxDismissals";
import { approvalsApi } from "../api/approvals";
import { authApi } from "../api/auth";
import { dashboardApi } from "../api/dashboard";
import { heartbeatsApi } from "../api/heartbeats";
import { issuesApi } from "../api/issues";
import { queryKeys } from "../lib/queryKeys";
import { useLocalInboxArchiveIssueIds } from "../lib/inboxArchiveCache";
import { usePublishSharedQueryData, useSharedPollingQuery } from "./useSharedPolling";
import {
  buildInboxActionSections,
  buildInboxDismissedAtByKey,
  INBOX_REVIEW_WINDOW_MS,
  computeInboxBadgeData,
  loadDismissedInboxAlerts,
  saveDismissedInboxAlerts,
  loadReadInboxItems,
  saveReadInboxItems,
  READ_ITEMS_KEY,
} from "../lib/inbox";

const OPEN_ISSUE_STATUSES = "backlog,todo,in_progress,in_review,blocked";
const INBOX_ISSUE_PAGE_SIZE = 500;
const INBOX_BADGE_HEARTBEAT_RUN_LIMIT = 200;
const INBOX_BADGE_HOT_PATH_STALE_MS = 30_000;

export function useDismissedInboxAlerts() {
  const [dismissed, setDismissed] = useState<Set<string>>(loadDismissedInboxAlerts);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== "paperclip:inbox:dismissed") return;
      setDismissed(loadDismissedInboxAlerts());
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const dismiss = (id: string) => {
    setDismissed((prev) => {
      const next = new Set(prev);
      next.add(id);
      saveDismissedInboxAlerts(next);
      return next;
    });
  };

  return { dismissed, dismiss };
}

export function useInboxDismissals(companyId: string | null | undefined) {
  const queryClient = useQueryClient();
  const queryKey = companyId
    ? queryKeys.inboxDismissals(companyId)
    : ["inbox-dismissals", "__disabled__"] as const;

  const { data: dismissals = [], isPending: isLoading, error } = useQuery({
    queryKey,
    queryFn: () => inboxDismissalsApi.list(companyId!),
    enabled: !!companyId,
  });

  const dismissMutation = useMutation({
    mutationFn: ({ itemKey }: { itemKey: string }) => inboxDismissalsApi.dismiss(companyId!, itemKey),
    onMutate: async ({ itemKey }) => {
      if (!companyId) return { previous: [] as typeof dismissals };
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<typeof dismissals>(queryKey) ?? [];
      const now = new Date();
      queryClient.setQueryData(queryKey, [
        {
          id: `optimistic:${itemKey}`,
          companyId,
          userId: "me",
          itemKey,
          dismissedAt: now,
          createdAt: now,
          updatedAt: now,
        },
        ...previous.filter((dismissal) => dismissal.itemKey !== itemKey),
      ]);
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (!context) return;
      queryClient.setQueryData(queryKey, context.previous);
    },
    onSettled: () => {
      if (!companyId) return;
      invalidateDismissalConsumers();
    },
  });

  function invalidateDismissalConsumers() {
    if (!companyId) return;
    queryClient.invalidateQueries({ queryKey });
    queryClient.invalidateQueries({ queryKey: queryKeys.sidebarBadges(companyId) });
    // The attention feed derives its rows from server-side dismissals, so any
    // dismiss/snooze/restore must re-pull it to keep the queue and curtains in sync.
    queryClient.invalidateQueries({ queryKey: queryKeys.attention(companyId) });
  }

  const snoozeMutation = useMutation({
    mutationFn: ({ itemKey, snoozedUntil }: { itemKey: string; snoozedUntil: string }) =>
      inboxDismissalsApi.snooze(companyId!, itemKey, snoozedUntil),
    onSettled: invalidateDismissalConsumers,
  });

  const restoreMutation = useMutation({
    mutationFn: ({ itemKey }: { itemKey: string }) => inboxDismissalsApi.restore(companyId!, itemKey),
    onSettled: invalidateDismissalConsumers,
  });

  const dismissedAtByKey = useMemo(
    () => buildInboxDismissedAtByKey(dismissals),
    [dismissals],
  );

  // Stable identities (react-query keeps `mutate` referentially stable) so
  // consumers can hand these to memoized rows without breaking memoization.
  const dismissMutate = dismissMutation.mutate;
  const snoozeMutate = snoozeMutation.mutate;
  const restoreMutate = restoreMutation.mutate;
  const dismiss = useCallback((itemKey: string) => dismissMutate({ itemKey }), [dismissMutate]);
  const snooze = useCallback(
    (itemKey: string, snoozedUntil: string) => snoozeMutate({ itemKey, snoozedUntil }),
    [snoozeMutate],
  );
  const restore = useCallback((itemKey: string) => restoreMutate({ itemKey }), [restoreMutate]);

  return {
    dismissals,
    isLoading: !!companyId && isLoading,
    error,
    actionError: dismissMutation.error,
    dismissedAtByKey,
    dismiss,
    snooze,
    restore,
    isPending: dismissMutation.isPending || snoozeMutation.isPending || restoreMutation.isPending,
  };
}

export function useReadInboxItems() {
  const [readItems, setReadItems] = useState<Set<string>>(loadReadInboxItems);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== READ_ITEMS_KEY) return;
      setReadItems(loadReadInboxItems());
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const markRead = (id: string) => {
    setReadItems((prev) => {
      const next = new Set(prev);
      next.add(id);
      saveReadInboxItems(next);
      return next;
    });
  };

  const markUnread = (id: string) => {
    setReadItems((prev) => {
      const next = new Set(prev);
      next.delete(id);
      saveReadInboxItems(next);
      return next;
    });
  };

  return { readItems, markRead, markUnread };
}

function useInboxActionSources(companyId: string | null | undefined) {
  const { selectedCompany } = useCompany();
  const executiveProxy = selectedCompany && selectedCompany.id === companyId ? selectedCompany.interactionResolverGovernance?.executiveProxy : undefined;
  const locallyArchivedIssueIds = useLocalInboxArchiveIssueIds(companyId);
  const { dismissedAtByKey, dismiss, isPending: dismissing, actionError: dismissalActionError, isLoading: dismissalsLoading, error: dismissalsError } = useInboxDismissals(companyId);
  const session = useQuery({
    queryKey: queryKeys.auth.session,
    queryFn: () => authApi.getSession(),
  });
  const approvals = useQuery({
    queryKey: queryKeys.approvals.list(companyId!),
    queryFn: () => approvalsApi.list(companyId!),
    enabled: !!companyId,
  });
  const joinRequests = useQuery({
    queryKey: queryKeys.access.joinRequests(companyId!),
    queryFn: async () => {
      try {
        return await accessApi.listJoinRequests(companyId!, "pending_approval");
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return [];
        throw err;
      }
    },
    enabled: !!companyId,
    retry: false,
  });

  const issuesQueryKey = [...queryKeys.issues.list(companyId!), "needs-you"] as const;
  const sharedIssues = useSharedPollingQuery({
    companyId,
    resourceKey: "inbox:needs-you",
    queryKey: issuesQueryKey,
    enabled: !!companyId,
  });
  const issues = useQuery({
    queryKey: issuesQueryKey,
    queryFn: async ({ signal }) => {
      const completedAfter = new Date(Date.now() - INBOX_REVIEW_WINDOW_MS).toISOString();
      const common = { inboxArchivedByUserId: "me", includeInboxSummary: true, includeLiveDescendantSummary: true, limit: INBOX_ISSUE_PAGE_SIZE } as const;
      const personal = { touchedByUserId: "me" } as const;
      async function listPages(filters: NonNullable<Parameters<typeof issuesApi.list>[1]>) {
        const rows: Issue[] = [];
        for (let offset = 0; ; offset += INBOX_ISSUE_PAGE_SIZE) {
          const page = await issuesApi.list(companyId!, { ...common, ...filters, offset }, { signal });
          rows.push(...page);
          if (page.length < INBOX_ISSUE_PAGE_SIZE) return rows;
        }
      }
      // Older unread deliveries need their own query because the cutoff applies to the whole request.
      const [open, recent, unreadDone, blocked] = await Promise.all([
        listPages({ ...personal, status: OPEN_ISSUE_STATUSES }),
        listPages({ ...personal, status: "done", completedAfter }),
        listPages({ ...personal, status: "done", unreadForUserId: "me" }),
        listPages({ attention: "blocked" }),
      ]);
      return { mine: [...open, ...recent, ...unreadDone], blocked };
    },
    enabled: !!companyId,
    staleTime: INBOX_BADGE_HOT_PATH_STALE_MS,
  });
  usePublishSharedQueryData(sharedIssues, issues.data, issues.dataUpdatedAt);

  const heartbeatRuns = useQuery({
    queryKey: [...queryKeys.heartbeats(companyId!), "limit", INBOX_BADGE_HEARTBEAT_RUN_LIMIT],
    queryFn: () => heartbeatsApi.list(companyId!, undefined, INBOX_BADGE_HEARTBEAT_RUN_LIMIT, { summary: true }),
    enabled: !!companyId,
    staleTime: INBOX_BADGE_HOT_PATH_STALE_MS,
  });
  const sources = useMemo(() => {
    const withoutLocalArchives = (rows: Issue[]) => rows.filter((issue) => !locallyArchivedIssueIds.has(issue.id));
    return {
      executiveProxy,
      approvals: approvals.data ?? [],
      joinRequests: joinRequests.data ?? [],
      mineIssues: withoutLocalArchives(issues.data?.mine ?? []),
      blockedIssues: withoutLocalArchives(issues.data?.blocked ?? []),
      heartbeatRuns: heartbeatRuns.data ?? [],
      dismissedAtByKey,
      currentUserId: session.data?.user.id ?? session.data?.session.userId ?? null,
    };
  }, [executiveProxy, approvals.data, joinRequests.data, issues.data, heartbeatRuns.data, dismissedAtByKey, locallyArchivedIssueIds, session.data]);
  return {
    sources,
    dismiss,
    dismissing,
    dismissalActionError,
    isLoading: !!companyId && (dismissalsLoading || [session, approvals, joinRequests, issues, heartbeatRuns].some((query) => query.isPending)),
    error: dismissalsError ?? session.error ?? approvals.error ?? joinRequests.error ?? issues.error ?? heartbeatRuns.error,
  };
}

export function useInboxActionCenter(companyId: string | null | undefined, showRawAlerts = false) {
  const actionCenter = useInboxActionSources(companyId);
  return { ...actionCenter, sections: buildInboxActionSections({ ...actionCenter.sources, showRawAlerts }) };
}

export function useInboxBadge(companyId: string | null | undefined) {
  const { sources } = useInboxActionSources(companyId);
  const { dismissed: dismissedAlerts } = useDismissedInboxAlerts();
  const dashboardQueryKey = queryKeys.dashboard(companyId!);
  const sharedDashboard = useSharedPollingQuery({
    companyId,
    resourceKey: "dashboard",
    queryKey: dashboardQueryKey,
    enabled: !!companyId,
  });
  const { data: dashboard, dataUpdatedAt } = useQuery({
    queryKey: dashboardQueryKey,
    queryFn: () => dashboardApi.summary(companyId!),
    enabled: !!companyId,
  });
  usePublishSharedQueryData(sharedDashboard, dashboard, dataUpdatedAt);

  const badge = computeInboxBadgeData({ ...sources, dashboard, dismissedAlerts });
  // The legacy sidebar still uses failedRuns as its danger indicator.
  return { ...badge, failedRuns: badge.rescue };
}
