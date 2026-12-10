import { describe, expect, it, vi } from "vitest";
import type { agents } from "@paperclipai/db";
import { listAntigravityModels } from "../adapters/antigravity-local.js";
import { agentForIssueAdapter, effectiveIssueAdapterType, issueModelOverrideError } from "../services/issue-model-override.js";

vi.mock("../adapters/antigravity-local.js", async (load) => ({
  ...await load<typeof import("../adapters/antigravity-local.js")>(),
  listAntigravityModels: vi.fn(async () => [{ id: "gemini-4-hydrogen-high", label: "Gemini High" }]),
}));

const agent = {
  companyId: "company",
  adapterType: "codex_local",
  adapterConfig: {
    model: "gpt-6.2-astra", command: "codex", modelReasoningEffort: "high",
    cwd: "/workspace", instructionsFilePath: "/workspace/AGENTS.md", timeoutSec: 120,
    env: { LANG: "en_US.UTF-8", OPENAI_API_KEY: "source-credential" },
  },
  runtimeConfig: {},
} as typeof agents.$inferSelect;

describe("issue adapter selection", () => {
  it.each(["process", "http", "unknown"])("rejects %s even without a model", async adapterType => {
    expect(await issueModelOverrideError(agent, { adapterType })).toContain("not a registered model-capable local adapter");
  });

  it("validates against the target adapter's company catalog", async () => {
    const overrides = { adapterType: " antigravity_local ", adapterConfig: { model: "gemini-4-hydrogen-high" } };
    expect(effectiveIssueAdapterType(agent.adapterType, overrides)).toBe("antigravity_local");
    expect(await issueModelOverrideError(agent, overrides)).toBeNull();
    expect(listAntigravityModels).toHaveBeenCalledWith(agent.companyId);
    expect(await issueModelOverrideError(agent, { ...overrides, adapterConfig: { model: "gpt-6.2-astra" } })).toContain("unavailable");
    expect(await issueModelOverrideError(agent, { ...overrides, adapterConfig: { command: "codex" } })).toContain("only support");
  });

  it("carries portable config and preserves the unmodified agent when using its default", () => {
    expect(agentForIssueAdapter(agent, "antigravity_local").adapterConfig.permissionMode).toBe("approve-workspace");
    expect(agentForIssueAdapter(agent, "gemini_local").adapterConfig).toEqual({
      permissionMode: "approve-reads", cwd: "/workspace", instructionsFilePath: "/workspace/AGENTS.md", timeoutSec: 120, env: { LANG: "en_US.UTF-8" },
    });
    for (const adapterType of [undefined, null, " ", "codex_local"]) {
      expect(agentForIssueAdapter(agent, effectiveIssueAdapterType(agent.adapterType, { adapterType }))).toBe(agent);
    }
  });
});
