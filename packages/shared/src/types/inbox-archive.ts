import type { z } from "zod";
import type { bulkArchiveFiltersSchema } from "../validators/issue.js";

export interface InboxArchiveUndo {
  archivedAt: string;
  issueIds: string[];
}

export interface InboxArchiveResult {
  id: string;
  archivedAt: string;
  archivedIssueIds?: string[];
  skippedActiveCount?: number;
  closedIssueIds?: string[];
  undo?: InboxArchiveUndo;
}

export type BulkArchiveFilters = z.infer<typeof bulkArchiveFiltersSchema>;

export interface BulkArchiveGroup {
  id: string;
  identifier: string | null;
  title: string;
  reason: "unfinished" | "active" | "approval" | "recovery" | "restricted" | null;
  hasUnfinished?: boolean;
  taskCount?: number;
  tasks: Array<{ id: string; identifier: string | null; title: string }>;
}

export interface BulkArchiveResult {
  archivedGroupIds: string[];
  skippedGroupIds: string[];
  undo: InboxArchiveUndo | null;
}

export interface ArchiveSelectionTask {
  id: string;
  parentId: string | null;
  identifier: string | null;
  title: string;
  reason: BulkArchiveGroup["reason"] | "descendants" | "archived";
}

export interface ArchiveSelectionResult {
  archivedIssueIds: string[];
  skippedIssueIds: string[];
  undo: InboxArchiveUndo | null;
}
