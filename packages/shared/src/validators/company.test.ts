import { describe, expect, it } from "vitest";
import {
  createCompanySchema,
  executiveProxyConfigSchema,
  updateCompanyBrandingSchema,
  updateCompanySchema,
} from "./company.js";
import { resolveExecutiveProxyConfig } from "../types/company.js";
import { portabilityCompanyManifestEntrySchema } from "./company-portability.js";

describe("company schemas without the retired settings", () => {
  it("strips brandColor and attachmentMaxBytes from a create payload", () => {
    const parsed = createCompanySchema.parse({
      name: "Acme",
      brandColor: "#123456",
      attachmentMaxBytes: 25_000_000,
    });

    expect(parsed).not.toHaveProperty("brandColor");
    expect(parsed).not.toHaveProperty("attachmentMaxBytes");
    expect(parsed.name).toBe("Acme");
  });

  it("strips brandColor and attachmentMaxBytes from an update payload", () => {
    const parsed = updateCompanySchema.parse({
      description: "Updated",
      brandColor: "#123456",
      attachmentMaxBytes: 25_000_000,
    });

    expect(parsed).not.toHaveProperty("brandColor");
    expect(parsed).not.toHaveProperty("attachmentMaxBytes");
    expect(parsed.description).toBe("Updated");
  });

  it("rejects brandColor on the strict branding schema", () => {
    const result = updateCompanyBrandingSchema.safeParse({
      name: "Acme",
      brandColor: "#123456",
    });

    expect(result.success).toBe(false);
  });

  it("still accepts the remaining branding fields", () => {
    const result = updateCompanyBrandingSchema.safeParse({
      name: "Acme",
      description: null,
      logoAssetId: "11111111-1111-4111-8111-111111111111",
    });

    expect(result.success).toBe(true);
  });

  it("requires at least one branding field", () => {
    expect(updateCompanyBrandingSchema.safeParse({}).success).toBe(false);
  });
});

describe("portability company manifest tolerance", () => {
  it("accepts a legacy manifest entry carrying the retired keys and ignores them", () => {
    const parsed = portabilityCompanyManifestEntrySchema.parse({
      path: "company.md",
      name: "Acme",
      description: null,
      brandColor: "#5c5fff",
      logoPath: null,
      attachmentMaxBytes: 25_000_000,
      requireBoardApprovalForNewAgents: false,
    });

    expect(parsed).not.toHaveProperty("brandColor");
    expect(parsed).not.toHaveProperty("attachmentMaxBytes");
    expect(parsed.name).toBe("Acme");
  });
});

describe("Executive Proxy routine rollover", () => {
  it("defaults legacy settings to on and preserves an explicit opt-out", () => {
    const oldSettings = executiveProxyConfigSchema.parse({ enabled: true });
    expect(resolveExecutiveProxyConfig({ executiveProxy: oldSettings }).autoArchiveStaleBlockedRoutines).toBe(true);
    const optedOut = executiveProxyConfigSchema.parse({ enabled: true, autoArchiveStaleBlockedRoutines: false });
    expect(resolveExecutiveProxyConfig({ executiveProxy: optedOut }).autoArchiveStaleBlockedRoutines).toBe(false);
    expect(executiveProxyConfigSchema.safeParse({ autoArchiveStaleBlockedRoutines: "false" }).success).toBe(false);
  });
});
