import { describe, expect, it } from "vitest";
import { addIssueCommentSchema, issueAssigneeAdapterOverridesSchema } from "./issue.js";

describe("issue adapter overrides", () => {
  it.each([undefined, null, "", " gemini_local "])("accepts adapter type %s", adapterType => {
    const overrides = { adapterType, adapterConfig: { model: "gemini-3-pro-preview" }, useProjectWorkspace: true };
    expect(issueAssigneeAdapterOverridesSchema.parse(overrides)).toEqual(overrides);
    expect(addIssueCommentSchema.parse({ body: "Hello", assigneeAdapterOverrides: overrides }).assigneeAdapterOverrides).toEqual(overrides);
  });

  it("rejects non-string adapter types", () => {
    expect(issueAssigneeAdapterOverridesSchema.safeParse({ adapterType: 42 }).success).toBe(false);
  });
});
