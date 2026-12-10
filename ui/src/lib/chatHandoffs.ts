import type { ChatHandoffTaskSummary } from "@paperclipai/shared";

export function handoffIsBlocked(task: ChatHandoffTaskSummary) {
  return task.status !== "done" && task.status !== "cancelled"
    && (task.status === "blocked" || task.proxyAttention?.handlingState === "escalated_to_board");
}

export function handoffLiveCount(task: ChatHandoffTaskSummary) {
  return Number(task.isLive) + task.liveDescendantCount;
}

export function handoffIsActive(task: ChatHandoffTaskSummary) {
  return task.status !== "done" && task.status !== "cancelled" || handoffLiveCount(task) > 0;
}
