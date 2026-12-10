import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  antigravityLocalAdapter, configureAntigravityDeployment, listAntigravityModels,
} from "../adapters/antigravity-local.js";

import { allowsAntigravityTaskTools } from "../services/native-runtime/antigravity-task-permissions.js";

const executeAcpx = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("@paperclipai/adapter-utils/acpx-engine/execute", async (importOriginal) => ({
  ...await importOriginal<typeof import("@paperclipai/adapter-utils/acpx-engine/execute")>(),
  createAcpxEngineExecutor: () => executeAcpx,
}));

const runCommand = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  return { ...actual, execFile: Object.assign(vi.fn(), { [promisify.custom]: runCommand }) };
});

describe("Antigravity deployment gate", () => {
  let dataDir: string;
  let companyId: string;
  let profileDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), "paperclip-antigravity-deployment-"));
    companyId = randomUUID();
    profileDir = path.join(dataDir, "antigravity", companyId);
    await mkdir(profileDir, { recursive: true });
    vi.stubEnv("PAPERCLIP_LOCAL_DIR", dataDir);
    runCommand.mockResolvedValue({ stdout: "gemini-4-neon-high\tGemini 4 Neon\n", stderr: "" });
  });

  afterEach(async () => {
    runCommand.mockReset();
    vi.unstubAllEnvs();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("passes unrestricted permissions without a sandbox profile", async () => {
    configureAntigravityDeployment({ deploymentMode: "local_trusted", deploymentExposure: "private" });
    expect(allowsAntigravityTaskTools("approve-all")).toBe(true);
    await antigravityLocalAdapter.execute({
      agent: { companyId }, config: { permissionMode: "approve-all" }, context: {},
    } as never);
    const config = executeAcpx.mock.calls.at(-1)![0].config;
    expect(config.permissionMode).toBe("approve-all");
    expect(config.agentCommand).toContain("--dangerously-skip-permissions");
    expect(config.agentCommand).not.toContain("--sandbox");
    expect(config.agentCommand).not.toContain("--cli_dir_name");
  });

  it.each(["local_trusted", "authenticated"] as const)("allows %s private deployment", async (deploymentMode) => {
    configureAntigravityDeployment({ deploymentMode, deploymentExposure: "private" });
    const result = await antigravityLocalAdapter.testEnvironment!({
      companyId, adapterType: "antigravity_local", config: {},
    });
    expect(result.status).toBe("pass");
    expect(runCommand).toHaveBeenCalledWith("agy", ["models"], expect.objectContaining({
      cwd: profileDir,
      env: expect.objectContaining({ XDG_CONFIG_HOME: path.join(profileDir, ".config") }),
    }));
  });

  it("rejects public authenticated deployment even when company models are cached", async () => {
    configureAntigravityDeployment({ deploymentMode: "authenticated", deploymentExposure: "private" });
    await expect(listAntigravityModels(companyId)).resolves.toHaveLength(1);
    runCommand.mockClear();

    configureAntigravityDeployment({ deploymentMode: "authenticated", deploymentExposure: "public" });
    vi.stubEnv("PAPERCLIP_DEPLOYMENT_EXPOSURE", "private");
    expect(() => listAntigravityModels(companyId)).toThrow("private authenticated Paperclip");
    const result = await antigravityLocalAdapter.testEnvironment!({
      companyId, adapterType: "antigravity_local", config: {},
    });
    expect(result.status).toBe("fail");
    expect(runCommand).not.toHaveBeenCalled();
  });
});
