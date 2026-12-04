import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { batchSwitchAgentModelSchema, switchAgentModelSchema } from "@paperclipai/shared";
import { describe, expect, it, vi } from "vitest";
import { agentRecordQueries, type AgentConfigurationPatch, type AgentConfigurationRecord, type UpdateAgentOptions } from "../lib/agent-records.js";
import { sanitizeRecord } from "../redaction.js";
import { prepareAgentConfiguration } from "../services/agent-configuration.js";
import { agentService } from "../services/agents.js";

const { updateConfiguration } = vi.hoisted(() => ({ updateConfiguration: vi.fn() }));
vi.mock("../services/agent-lifecycle.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../services/agent-lifecycle.js")>(),
  createAgentLifecycle: () => ({ updateConfiguration }),
}));

type TestAgent = Pick<AgentConfigurationRecord, "id" | "companyId" | "status" | "name" | "adapterType" | "adapterConfig" | "runtimeConfig">;
const companyId = "cd7586e4-f3bd-45ef-9f40-a61155315ff5";
const ids = [
  "fb654f87-1c1b-4df5-b61c-107170c510ba",
  "ce132da3-cc55-44f6-a2bd-284c173fe6a5",
  "0f54e870-6fe6-4078-96b0-e7ef763c3295",
];
const actor = { actorType: "user", actorId: "local-board" } as const;

const antigravityConfig = {
  model: "gemini-primary",
  effort: "high",
  permissionMode: "approve-reads",
  cwd: "/workspace",
  instructionsFilePath: "/workspace/AGENTS.md",
  instructionsBundleMode: "managed",
  env: { PRIVATE: { type: "plain", value: "private original environment" } },
  adapterSpecific: { nested: true },
};

function fixture() {
  const rows: TestAgent[] = [
    {
      id: ids[0]!, companyId, name: "Gemini", status: "running", adapterType: "antigravity_local",
      adapterConfig: antigravityConfig,
      runtimeConfig: {
        heartbeat: { enabled: true },
        modelFallbacks: [
          { adapterType: "codex_local", model: "gpt-6.2-sol", effort: "medium" },
          { model: "other-model" },
        ],
      },
    },
    {
      id: ids[1]!, companyId, name: "Codex", status: "paused", adapterType: "codex_local",
      adapterConfig: { model: "gpt-6.2-astra", modelReasoningEffort: "xhigh", cwd: "/other" },
      runtimeConfig: {},
    },
  ];
  const dialect = new PgDialect();
  const db = {
    select: () => ({
      from: () => ({
        where: async (query: SQL) => {
          const [id, company] = dialect.sqlToQuery(query).params;
          return rows.filter((row) => row.id === id && row.companyId === company);
        },
      }),
    }),
  } as unknown as Db;
  updateConfiguration.mockReset().mockImplementation(async (id: string, patch: AgentConfigurationPatch) => {
    const index = rows.findIndex((row) => row.id === id);
    const saved = rows[index] = { ...rows[index]!, ...patch } as TestAgent;
    return agentRecordQueries(db).normalizeAgentRow(saved as AgentConfigurationRecord);
  });
  const checks = { authorize: vi.fn(async () => {}), validateTarget: vi.fn(async () => {}) };
  return { rows, db, checks, service: agentService(db) };
}

describe("switch-model", () => {
  it("switches a running Gemini agent to Codex, keeps the first backup, and restores the exact config", async () => {
    const { service, checks, rows } = fixture();
    const originalRuntime = rows[0]!.runtimeConfig;
    const switched = await service.switchModel(companyId, ids[0]!, switchAgentModelSchema.parse({ mode: "fallback" }), actor, checks);
    expect(switched).toMatchObject({
      appliesOnNextRun: true,
      agent: {
        status: "running",
        adapterType: "codex_local",
        adapterConfig: { model: "gpt-6.2-sol", modelReasoningEffort: "medium", cwd: "/workspace", instructionsFilePath: "/workspace/AGENTS.md" },
        runtimeConfig: { primaryModelBackup: { adapterType: "antigravity_local", model: "gemini-primary", effort: "high" } },
      },
    });
    const firstBackup = rows[0]!.runtimeConfig.primaryModelBackup;
    expect(firstBackup).toMatchObject({ adapterConfig: antigravityConfig });
    expect(switched.agent.adapterConfig).not.toHaveProperty("env");
    expect(switched.agent.adapterConfig).not.toHaveProperty("effort");
    expect(switched.agent.runtimeConfig.primaryModelBackup).not.toHaveProperty("adapterConfig");
    expect(sanitizeRecord(rows[0]!.runtimeConfig).primaryModelBackup).not.toHaveProperty("adapterConfig");

    const again = await service.switchModel(companyId, ids[0]!, { mode: "fallback", fallbackIndex: 1 }, actor, checks);
    expect(again.agent).toMatchObject({ adapterType: "codex_local", adapterConfig: { model: "other-model" } });
    expect(again.agent.adapterConfig).not.toHaveProperty("modelReasoningEffort");
    expect(rows[0]!.runtimeConfig.primaryModelBackup).toEqual(firstBackup);

    const restored = await service.switchModel(companyId, ids[0]!, { mode: "restore" }, actor, checks);
    expect(restored.agent.adapterType).toBe("antigravity_local");
    expect(restored.agent.adapterConfig).toEqual(antigravityConfig);
    expect(restored.agent.runtimeConfig).toEqual(originalRuntime);
    expect(restored.appliesOnNextRun).toBe(true);
    expect(updateConfiguration).toHaveBeenLastCalledWith(ids[0], expect.not.objectContaining({ status: expect.anything() }), expect.objectContaining({
      recordRevision: expect.objectContaining({ source: "model_switch" }),
    }));
    await expect(service.switchModel(companyId, ids[0]!, { mode: "restore" }, actor, checks)).rejects.toThrow("No original model backup");
  });

  it("keeps the server-owned backup across a stale ordinary edit and rejects concurrent model edits", async () => {
    const { service, checks, rows, db } = fixture();
    await service.switchModel(companyId, ids[0]!, { mode: "fallback" }, actor, checks);
    const current = rows[0]! as AgentConfigurationRecord;
    const [, patch, options] = updateConfiguration.mock.calls[0] as [string, AgentConfigurationPatch, UpdateAgentOptions];
    const normalSave = await prepareAgentConfiguration(db, current, { runtimeConfig: { primaryModelBackup: { bogus: true } } });
    expect(normalSave.runtimeConfig?.primaryModelBackup).toEqual(current.runtimeConfig.primaryModelBackup);
    await expect(prepareAgentConfiguration(db, current, patch, options)).rejects.toThrow("configuration changed");
  });

  it("authorizes the selected agent before evaluating its model settings", async () => {
    const { service, checks } = fixture();
    const otherCompany = "45813c6d-6e99-4089-b4da-31211a3e7917";
    await expect(service.switchModel(otherCompany, ids[0]!, { mode: "restore" }, actor, checks)).rejects.toThrow("Agent not found");
    expect(checks.authorize).not.toHaveBeenCalled();
    checks.authorize.mockRejectedValueOnce(new Error("Access denied"));
    await expect(service.switchModel(companyId, ids[0]!, { mode: "restore" }, actor, checks)).rejects.toThrow("Access denied");
    expect(updateConfiguration).not.toHaveBeenCalled();
  });
});

describe("batch-switch-model", () => {
  it("filters Gemini agents and restores the original config using onlySwitched", async () => {
    const { service, checks, rows } = fixture();
    const useFallback = batchSwitchAgentModelSchema.parse({
      mode: "fallback", filter: { onlyWithFallback: true, adapterType: "antigravity_local" },
    });
    const result = await service.batchSwitchModel(companyId, rows, useFallback, actor, checks);
    expect(result).toMatchObject({
      totalMatched: 1, updatedCount: 1, skippedCount: 0,
      updated: [{ id: ids[0], adapterType: "codex_local", model: "gpt-6.2-sol", appliesOnNextRun: true }],
    });
    const restored = await service.batchSwitchModel(companyId, rows, { mode: "restore", filter: { onlySwitched: true } }, actor, checks);
    expect(restored).toMatchObject({ totalMatched: 1, updatedCount: 1, skippedCount: 0 });
    expect(rows[0]!.adapterConfig).toEqual(antigravityConfig);
  });

  it("switches configured fallbacks across adapters and excludes agents already switched", async () => {
    const { service, checks, rows } = fixture();
    rows[1]!.runtimeConfig.modelFallbacks = [{ model: "gpt-backup" }];
    const request = batchSwitchAgentModelSchema.parse({
      mode: "fallback", filter: { onlyWithFallback: true, onlyUnswitched: true },
    });

    const result = await service.batchSwitchModel(companyId, rows, request, actor, checks);
    expect(result).toMatchObject({
      totalMatched: 2, updatedCount: 2, skippedCount: 0,
      updated: [{ id: ids[0], model: "gpt-6.2-sol" }, { id: ids[1], model: "gpt-backup" }],
    });
    await expect(service.batchSwitchModel(companyId, rows, request, actor, checks))
      .resolves.toMatchObject({ totalMatched: 0, updatedCount: 0, skippedCount: 0 });
  });

  it("deduplicates IDs, reports skipped targets and restores Codex settings after a custom Antigravity switch", async () => {
    const { service, checks, rows } = fixture();
    const original = rows[1]!.adapterConfig;
    const fallback = await service.batchSwitchModel(companyId, rows, { mode: "fallback", agentIds: [ids[0]!, ids[0]!, ids[1]!, ids[2]!] }, actor, checks);
    expect(fallback).toMatchObject({
      totalMatched: 2, updatedCount: 1, skippedCount: 2,
      skipped: [{ id: ids[2], reason: "Agent not found" }, { id: ids[1], reason: "The requested fallback model is not configured" }],
    });
    const custom = batchSwitchAgentModelSchema.parse({ mode: "custom", agentIds: [ids[1]], adapterType: "antigravity_local", model: "gemini-fallback", effort: "low" });
    await service.batchSwitchModel(companyId, rows, custom, actor, checks);
    expect(rows[1]).toMatchObject({ status: "paused", adapterType: "antigravity_local", adapterConfig: { model: "gemini-fallback", effort: "low" } });
    expect(rows[1]!.adapterConfig).not.toHaveProperty("modelReasoningEffort");
    await service.batchSwitchModel(companyId, rows, { mode: "restore", agentIds: [ids[1]!] }, actor, checks);
    expect(rows[1]!.adapterConfig).toEqual(original);
    expect(rows[1]!.runtimeConfig).not.toHaveProperty("primaryModelBackup");
  });

  it("rejects invalid modes and ambiguous or missing batch targets", () => {
    expect(switchAgentModelSchema.safeParse({ mode: "fallback", fallbackIndex: -1 }).success).toBe(false);
    expect(switchAgentModelSchema.safeParse({ mode: "custom", model: "test" }).success).toBe(false);
    expect(batchSwitchAgentModelSchema.safeParse({ mode: "restore" }).success).toBe(false);
    expect(batchSwitchAgentModelSchema.safeParse({ mode: "restore", agentIds: [ids[0]], filter: {} }).success).toBe(false);
  });
});
