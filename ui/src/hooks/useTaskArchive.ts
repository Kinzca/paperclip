import { useMutation, useQueryClient } from "@tanstack/react-query";
import { issuesApi } from "@/api/issues";
import { invalidateInboxIssueQueries } from "@/lib/inboxArchiveCache";
import { queryKeys } from "@/lib/queryKeys";

export function useTaskArchive() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, closeUnfinished }: { id: string; companyId: string; closeUnfinished?: "cancelled" }) =>
      closeUnfinished ? issuesApi.archiveFromInbox(id, true, true, closeUnfinished) : issuesApi.archiveFromInbox(id, true),
    onSuccess: async (result, { id, companyId }) => {
      await Promise.all([
        invalidateInboxIssueQueries(client, companyId),
        client.invalidateQueries({ queryKey: ["archived-chats", companyId] }),
        client.invalidateQueries({ queryKey: ["bulk-archive", companyId] }),
        ...[...new Set([id, ...(result.closedIssueIds ?? [])])].map((issueId) =>
          client.invalidateQueries({ queryKey: queryKeys.issues.detail(issueId) })),
      ]);
    },
  });
}
