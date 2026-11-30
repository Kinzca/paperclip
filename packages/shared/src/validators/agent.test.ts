import { describe, expect, it } from "vitest";
import { resolveRunTimeoutExtensionSchema, updateAgentSchema } from "./agent.js";

describe("agent update schema", () => {
  it.each(["paused", "idle", "terminated"])("accepts lifecycle status request %s", status => {
    expect(updateAgentSchema.parse({ status })).toEqual({ status });
  });
  it.each(["active", "running", "error", "pending_approval"])("rejects direct status write %s", status => {
    const result = updateAgentSchema.safeParse({ name: "Renamed", status });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ["status"] }),
    ]));
  });
  it.each([{ spentMonthlyCents: 0 }, { name: "Renamed", spentMonthlyCents: 10 }])("rejects spend totals: %j", payload => {
    const result = updateAgentSchema.safeParse(payload);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ["spentMonthlyCents"] }),
    ]));
  });
  it("accepts profile and budget limit changes", () => {
    expect(updateAgentSchema.parse({ name: "Renamed", budgetMonthlyCents: 100 })).toEqual({ name: "Renamed", budgetMonthlyCents: 100 });
  });
});

describe("adapter deadline settings", () => {
  it("preserves explicit zero and unrelated legacy adapter config", () => {
    const adapterConfig = { timeoutSec: 0, legacyField: "keep", timeoutExtensionPolicy: { enabled: false, maxExtensions: 0 } };
    expect(updateAgentSchema.parse({ adapterConfig })).toEqual({ adapterConfig });
    expect(updateAgentSchema.parse({ adapterConfig: { legacyField: "keep" } }).adapterConfig).toEqual({ legacyField: "keep" });
  });

  it.each([-1, Infinity, NaN])("rejects invalid timeout %s", (timeoutSec) => {
    expect(updateAgentSchema.safeParse({ adapterConfig: { timeoutSec } }).success).toBe(false);
  });

  it.each([{ enabled: "false" }, { extensionSec: 0 }, { leadSec: -1 }, { maxExtensions: 1.5 }])("rejects invalid extension policy %j", (timeoutExtensionPolicy) => {
    expect(updateAgentSchema.safeParse({ adapterConfig: { timeoutExtensionPolicy } }).success).toBe(false);
  });

  it("validates direct actions and custom extension durations", () => {
    expect(resolveRunTimeoutExtensionSchema.safeParse({ action: "extend", extraSec: 0.5 }).success).toBe(true);
    expect(resolveRunTimeoutExtensionSchema.safeParse({ action: "extend", extraSec: 0 }).success).toBe(false);
    expect(resolveRunTimeoutExtensionSchema.safeParse({ action: "deny", extraSec: 10 }).success).toBe(false);
  });
});
