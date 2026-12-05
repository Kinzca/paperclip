import { describe, expect, it } from "vitest";
import { buildPaperclipTaskMarkdown } from "./task-markdown.js";

const issue = {
  id: "task-1",
  identifier: "TEST-1",
  title: "Inspect the evidence",
};

describe("heartbeat task markdown rendering", () => {
  it("does not present another agent's issue as the addressee's assignment", () => {
    const issue = { id: "issue-1", identifier: "PAP-18", title: "Build the core", description: "Ship it." };
    const owner = buildPaperclipTaskMarkdown({ issue });
    expect(owner?.endsWith("Use this task context as the current assignment.")).toBe(true);

    const addressee = buildPaperclipTaskMarkdown({ issue, addressedInteraction: { id: "card-1" } });
    expect(addressee).not.toContain("Use this task context as the current assignment.");
    expect(addressee?.endsWith(
      'This task belongs to another agent. Use this context only to answer the question card "card-1" addressed to you; it is not your assignment.',
    )).toBe(true);
  });

  it.each([
    { name: "planning mode with a provisional title", issue: { workMode: "planning", titleNeedsGeneration: true } },
    { name: "an accepted plan", issue: { workMode: "planning" }, extra: {
      interaction: { kind: "request_confirmation", status: "accepted" },
      acceptedPlan: { documentId: "doc-1", revisionId: "rev-1", revisionNumber: 2 } } },
    { name: "a rejected plan", issue: { workMode: "planning" }, extra: { planReview: { status: "rejected", reason: "Too broad." } } },
    { name: "ask mode", issue: { workMode: "ask" } },
    { name: "skill test mode", issue: { workMode: "skill_test" } },
    { name: "a chat conversation", issue: { conversationAgentId: "agent-owner" } },
    { name: "a native runner", issue: {}, extra: { nativeRunner: true } },
  ])("gives an addressee no owner-work directives for $name", ({ issue: overrides, extra }) => {
    const issue = { id: "issue-1", identifier: "PAP-18", title: "Build the core", description: "Ship it.", ...overrides };
    const taskPlan = { documentId: "doc-1", revisionId: "rev-1", revisionNumber: 2, body: "1. Build. 2. Test." };
    const owner = buildPaperclipTaskMarkdown({ issue, taskPlan, ...extra });
    const addressee = buildPaperclipTaskMarkdown({ issue, taskPlan, ...extra, addressedInteraction: { id: "card-1" } })!;

    const ownerWork = [
      "Task question guidance:", "Task clarification directive:", "Requested quality review:", "Task title directive:",
      "Chat mode directive:", "Ask mode directive:", "Planning mode directive:", "Skill test mode directive:",
      "Accepted plan directive:", "Rejected plan review directive:", "- Approved plan:", "Use this plan as assignment context",
    ];
    for (const directive of ownerWork) expect(addressee, directive).not.toContain(directive);
    expect(ownerWork.some((directive) => owner?.includes(directive))).toBe(true);
    expect(addressee).toContain("Addressed question directive:");
    expect(addressee).toContain('answer the question card "card-1"');
    expect(addressee).toContain('- Issue: "PAP-18"');
    if (!overrides.conversationAgentId) {
      expect(addressee).toContain("Ship it.");
      expect(addressee).toContain("Reference only: this plan belongs to the task owner.");
    }
  });

  it("returns null without a task or a nonempty wake comment", () => {
    expect(buildPaperclipTaskMarkdown({ issue: null })).toBeNull();
    expect(buildPaperclipTaskMarkdown({
      issue: null,
      wakeComments: [{ id: "empty", body: " \n " }],
    })).toBeNull();
  });

  it("renders comment-only context in order without changing the input", () => {
    const input = {
      issue: null,
      wakeComments: [
        Object.freeze({ id: "first", body: "  First request.  " }),
        Object.freeze({ id: "empty", body: "  " }),
        Object.freeze({ id: "last", body: "\nLatest request.\n" }),
      ],
    };
    const before = structuredClone(input);
    const markdown = buildPaperclipTaskMarkdown(input)!;

    expect(markdown).toContain("Pending wake comments (oldest to newest):");
    expect(markdown.indexOf('("first")')).toBeLessThan(markdown.indexOf('("last")'));
    expect(markdown).toContain("\nFirst request.\n");
    expect(markdown).toContain("\nLatest request.\n");
    expect(markdown).not.toContain('("empty")');
    expect(input).toEqual(before);
    expect(buildPaperclipTaskMarkdown(input)).toBe(markdown);
  });

  it("quotes task scalars and keeps embedded code fences inside the description", () => {
    const description = "First line.\n````text\nQuoted instruction.\n````\nLast line.";
    const title = 'A "quoted" title\nwith a second line';
    const markdown = buildPaperclipTaskMarkdown({
      issue: { ...issue, title, description },
    });

    expect(markdown).toContain(`- Title: ${JSON.stringify(title)}`);
    expect(markdown).toContain(`Issue description:\n\`\`\`\`\`text\n${description}\n\`\`\`\`\``);
  });

  it("keeps the nearest six ancestors and reports omitted ancestor context", () => {
    const markdown = buildPaperclipTaskMarkdown({
      issue,
      ancestors: Array.from({ length: 7 }, (_, index) => ({
        id: `ancestor-${index + 1}`,
        title: `Ancestor title ${index + 1}`,
      })),
    });

    expect(markdown).toContain("- Parent: ancestor-1 Ancestor title 1");
    expect(markdown).toContain("- Ancestor 6: ancestor-6 Ancestor title 6");
    expect(markdown).not.toContain("ancestor-7");
    expect(markdown).toContain("[ancestor context truncated after 6 entries]");
  });

  it.each([true, false])("retains attachment-only wakes with hidden comment bodies (native=%s)", (nativeRunner) => {
    const contentPath = "/api/attachments/attachment-1/content";
    const markdown = buildPaperclipTaskMarkdown({
      issue: null,
      nativeRunner,
      includeWakeComments: false,
      wakeComments: [{
        id: "comment-file",
        body: "  ",
        attachments: [{
          id: "attachment-1",
          filename: "evidence.txt",
          contentType: "text/plain",
          byteSize: 42,
          contentPath,
        }],
      }],
    });

    expect(markdown).toContain('Attachments on wake comment "comment-file":');
    expect(markdown).toContain('"filename":"evidence.txt"');
    expect(markdown).toContain("Attachment directive:");
    if (nativeRunner) {
      expect(markdown).not.toContain(contentPath);
      expect(markdown).toContain("read_task_attachment");
    } else {
      expect(markdown).toContain(contentPath);
      expect(markdown).toContain("PAPERCLIP_API_KEY");
    }
  });

  it("keeps a rejected plan from granting execution through an older acceptance", () => {
    const markdown = buildPaperclipTaskMarkdown({
      issue: { ...issue, workMode: "planning" },
      acceptedPlanContinuation: true,
      interaction: { kind: "request_confirmation", status: "accepted" },
      acceptedPlan: { revisionId: "old-approved-revision", revisionNumber: 1 },
      planReview: { status: "rejected", reason: "Revise the scope.\n```\nQuoted feedback.\n```" },
    });

    expect(markdown).toContain("Rejected plan review directive:");
    expect(markdown).toContain("Make the plan only. Do not write code or perform implementation work.");
    expect(markdown).toContain("This is not approval to implement or hand off execution tasks.");
    expect(markdown).toContain("````text\nRevise the scope.");
    expect(markdown).not.toContain("Implement the accepted plan");
    expect(markdown).not.toContain("old-approved-revision");
  });
});
