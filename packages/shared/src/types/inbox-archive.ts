export interface InboxArchiveUndo {
  archivedAt: string;
  issueIds: string[];
}

export interface InboxArchiveResult {
  id: string;
  archivedAt: string;
  archivedIssueIds?: string[];
  skippedActiveCount?: number;
  undo?: InboxArchiveUndo;
}

export interface BulkArchiveFilters {
  projectId?: string;
  status?: "done" | "cancelled";
  includeArchived?: boolean;
}

export interface BulkArchiveGroup {
  id: string;
  identifier: string | null;
  title: string;
  reason: "unfinished" | "active" | "approval" | "recovery" | "restricted" | null;
  tasks: Array<{ id: string; identifier: string | null; title: string }>;
}

export interface BulkArchiveResult {
  archivedGroupIds: string[];
  skippedGroupIds: string[];
  undo: InboxArchiveUndo | null;
}
