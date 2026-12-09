import { createChatThreadSchema } from "@paperclipai/shared";
import { describe, expect, it, vi } from "vitest";
vi.mock("../services/issue-recovery-actions.js", () => ({ executiveProxyAttentionForIssues: vi.fn(async () => new Map()) }));
import { chatCompletionInstruction, listChatHandoffs, recordChatEscalation } from "../services/chat-completion-delivery.js";

describe("chat handoff summary", () => {
  it("keeps empty updates silent", () => {
    expect(chatCompletionInstruction({})).toBe("");
    expect(chatCompletionInstruction({ chatCompletionUpdates: [] })).toBe("");
  });
  it("requests a structured brief linked to the original acceptance item", () => {
    const text = chatCompletionInstruction({ chatCompletionUpdates: [{ id: "task-a", url: "/issues/T-1" }] });
    expect(text).toContain("Git branch/worktree");
    expect(text).toContain("acceptance link to the original task");
    expect(text).toContain("/issues/T-1");
  });
  it("loads all workspace, descendant and artifact facts in one query and normalizes dates", async () => {
    const execute = vi.fn(async () => [{ issueId: "task-a", updatedAt: "2026-12-09T00:00:00Z", completedAt: null,
      handoffCreatedAt: "2026-12-08T00:00:00Z", workspaceBranch: "topic-a", workspaceCwd: "/work/a",
      deliverableCounts: { documents: 1, attachments: 2, workProducts: 3, total: 6 } }]);
    const result = await listChatHandoffs({ execute } as any, "company-a", "chat-a", false);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result[0]).toMatchObject({ workspaceBranch: "topic-a", workspaceCwd: "/work/a", completedAt: null, proxyAttention: null });
    expect(result[0].updatedAt).toBeInstanceOf(Date);
    expect(result[0].deliverableCounts.total).toBe(6);
  });
});


describe("multi-topic lifecycle boundaries", () => {
  it("validates optional thread titles at the API boundary", () => {
    expect(createChatThreadSchema.parse({})).toEqual({});
    expect(createChatThreadSchema.parse({ title: "  Delivery  " })).toEqual({ title: "Delivery" });
    for (const title of ["", "  ", 123, "x".repeat(501)]) expect(createChatThreadSchema.safeParse({ title }).success).toBe(false);
  });

  it("keeps non-chat incidents out of conversation history", async () => {
    const insert = vi.fn();
    await recordChatEscalation({ execute: async () => [], insert } as any, { companyId: "company", issueId: "task", eventId: "incident", summary: "Decide" });
    expect(insert).not.toHaveBeenCalled();
  });

  it("uses the captured source thread and stable system identity for deduplication and unread state", async () => {
    const values: any[] = [];
    const update = vi.fn(() => ({ set: () => ({ where: async () => undefined }) }));
    const query: any = { from: () => query, where: () => query, for: async () => [{ id: "chat-a", conversationUserId: "owner", conversationSessionGeneration: 2 }] };
    const tx = { execute: async () => [{ id: "chat-a" }], select: () => query, update,
      insert: () => ({ values: (value: any) => { values.push(value); return { onConflictDoNothing: () => ({ returning: async () => values.length === 1 ? [{ id: "notice" }] : [] }) }; } }) };
    const input = { companyId: "company", issueId: "task-child", eventId: "recovery:1", summary: "Choose release", attempts: 2 };
    await recordChatEscalation(tx as any, input);
    await recordChatEscalation(tx as any, input);
    expect(values[0]).toMatchObject({ issueId: "chat-a", authorType: "system", authorUserId: "system:chat-lifecycle",
      conversationSessionGeneration: 2, clientRequestId: "chat-l2:recovery:1" });
    expect(values[0].body).toContain("/issues/task-child");
    expect(values[0].body).toContain("Proxy attempts: 2");
    expect(update).toHaveBeenCalledTimes(1);
  });
});
