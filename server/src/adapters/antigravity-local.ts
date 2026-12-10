import { execFile } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { createAcpxEngineExecutor } from "@paperclipai/adapter-utils/acpx-engine/execute";
import { sessionCodec } from "@paperclipai/adapter-utils/acpx-engine/session-codec";
import { readAdapterExecutionTarget } from "@paperclipai/adapter-utils/execution-target";
import { parseObject } from "@paperclipai/adapter-utils/server-utils";
import { shellQuote } from "@paperclipai/adapter-utils/ssh";
import { waitForAntigravityPermission } from "../services/native-runtime/antigravity-permission-bridge.js";
import { ANTIGRAVITY_TASK_MCP_CONNECTION, allowsAntigravityTaskTools, isAntigravityTaskPermission, openAntigravityTaskServer } from "../services/native-runtime/antigravity-task-permissions.js";
import { resolveDeploymentMode } from "../config-file.js";
import type { Config } from "../config.js";
import type { AdapterEnvironmentCheck, AdapterModel, ServerAdapterModule } from "./types.js";

const adapterType = "antigravity_local";
const accountEnvKeys = /^(?:AGY_|ANTIGRAVITY_|GEMINI_|GOOGLE_|CLOUDSDK_|XDG_|(?:HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|APPDATA|LOCALAPPDATA|PATH|DEFAULT_AUTH_REQUEST)$)/i;
const runCommand = promisify(execFile);
const workspaceProfile = "paperclip-workspace";
const workspaceSettings = JSON.stringify({
  enableTerminalSandbox: true,
  toolPermission: "proceed-in-sandbox",
  permissions: { deny: ["unsandboxed(*)"] },
}, null, 2) + "\n";
const executeAcpx = createAcpxEngineExecutor({
  adapterType,
  useStreamedAgentReply: true,
  onPermissionRequest: async (ctx, request, { signal }) => {
    if (ctx.config.antigravityRequestApproval === true) return waitForAntigravityPermission(ctx, request, { signal });
    // The fixed agy executable emits the structured provider dispatch name. A
    // run must also have received that exact tool from our authenticated server.
    // Provider permission kinds, argument strings and titles alone grant nothing.
    const call = request.raw.toolCall;
    if (isAntigravityTaskPermission(ctx.runId, {
      name: call._meta?.["paperclip/antigravityToolName"], kind: call.kind, title: call.title,
    }) &&
        request.raw.options.some(option => option.kind === "allow_once")) {
      return { outcome: "allow_once" };
    }
    return undefined;
  },
  classifyTerminalSessionFailure: (failure) => {
    if (failure.category !== "limit") return null;
    const text = [failure.title, failure.details].filter(Boolean).join("\n");
    return /\b(?:quota[ _-](?:exhausted|exceeded)|(?:usage|weekly|daily|subscription) limit (?:reached|exceeded)|(?:reached|hit) (?:your|the) (?:usage|weekly|daily|subscription) limit|(?:you(?:'|’)ve|you have) (?:run out of|exhausted) (?:your )?(?:[a-z]+ )?quota)\b/i.test(text)
      ? { errorCode: "provider_quota", errorFamily: "provider_quota" }
      : null;
  },
  resolveBillingIdentity: () => ({ provider: "google", biller: "google", billingType: "subscription" }),
});

type Deployment = Pick<Config, "deploymentMode" | "deploymentExposure">;
let serverDeployment: Deployment | undefined;

export function configureAntigravityDeployment({ deploymentMode, deploymentExposure }: Deployment): void {
  // Use the running server's exposure, which a later edit to its config file cannot change.
  serverDeployment = { deploymentMode, deploymentExposure };
}

function accountProfile(companyId: string, targetKind?: string) {
  const mode = serverDeployment?.deploymentMode ?? resolveDeploymentMode();
  const allowed = mode === "local_trusted" ||
    (mode === "authenticated" && serverDeployment?.deploymentExposure === "private");
  if ((targetKind && targetKind !== "local") || !allowed) {
    throw new Error("Google subscription sign-in requires local execution in a trusted local or private authenticated Paperclip deployment.");
  }
  const localDir = process.env.PAPERCLIP_LOCAL_DIR;
  if (!localDir) throw new Error("Start Paperclip with the studio's local launcher to use Google subscription sign-in.");

  // Resolve the account from the server-owned company ID, never agent configuration.
  const home = path.join(localDir, "antigravity", companyId);
  if (!statSync(home, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Sign in on the Paperclip host with: node scripts/local/antigravity.mjs login ${companyId}`);
  }
  if (process.platform === "darwin" &&
    statSync(path.join(home, "allow-macos-keychain"), { throwIfNoEntry: false })?.isFile()) {
    // Keep the OS home for Keychain lookup while isolating ACP settings and conversation files.
    return {
      home,
      args: ["--gemini-dir", path.join(home, ".gemini"), "--app-data-dir", "antigravity-cli"],
      env: { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE },
    };
  }
  return {
    home,
    args: [],
    env: {
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(home, "AppData", "Roaming"),
      LOCALAPPDATA: path.join(home, "AppData", "Local"),
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_CACHE_HOME: path.join(home, ".cache"),
      XDG_DATA_HOME: path.join(home, ".local", "share"),
    },
  };
}

const modelLists = new Map<string, { expiresAt: number; models: Promise<AdapterModel[]> }>();

export function listAntigravityModels(companyId: string): Promise<AdapterModel[]> {
  const profile = accountProfile(companyId);
  const cached = modelLists.get(companyId);
  if (cached && cached.expiresAt > Date.now()) return cached.models;
  const { PATH, SystemRoot, HTTPS_PROXY, HTTP_PROXY, NO_PROXY } = process.env;
  const models = runCommand("agy", ["models"], {
    cwd: profile.home,
    env: { ...profile.env, PATH, SystemRoot, HTTPS_PROXY, HTTP_PROXY, NO_PROXY },
    timeout: 10_000,
    windowsHide: true,
  }).then(({ stdout }) => {
    const entries = stdout.split(/\r?\n/).flatMap(line => {
      const [id, label] = line.trim().split("\t");
      return id && label && /^[a-z0-9][a-z0-9._-]*$/i.test(id) ? [{ id, label }] : [];
    });
    if (!entries.length) throw new Error("Antigravity returned an empty model list");
    return entries;
  }).catch((error: unknown) => {
    modelLists.delete(companyId);
    throw error;
  });
  modelLists.set(companyId, { expiresAt: Date.now() + 60_000, models });
  return models;
}

export const antigravityLocalAdapter: ServerAdapterModule = {
  type: adapterType,
  runtimeToolDelivery: "environment",
  supportsLocalAgentJwt: true,
  supportsInstructionsBundle: true,
  instructionsPathKey: "instructionsFilePath",
  sessionCodec,
  agentConfigurationDoc: "# Google Antigravity\n\nUses the `agy acp` runtime and the local Google subscription sign-in for this company. Install the official Antigravity CLI and authorize the company on the Paperclip host before running tasks.",
  models: [],
  getConfigSchema: () => ({
    fields: [{
      key: "permissionMode",
      label: "Tool permissions",
      type: "select",
      default: "approve-reads",
      options: [
        { value: "approve-all", label: "Full auto (approve all, unsandboxed)" },
        { value: "approve-reads", label: "Approve reads" },
        { value: "approve-paperclip", label: "Approve assigned Paperclip task tools" },
        { value: "approve-workspace", label: "Allow workspace edits and sandboxed commands" },
        { value: "request-approval", label: "Request Paperclip approval" },
        { value: "deny-all", label: "Deny requests" },
      ],
    }, {
      key: "antigravityImageAttachments",
      label: "Attach images to assigned tasks",
      type: "toggle",
      default: false,
      hint: "Allow the isolated local session to attach its generated images using the current task's authority.",
    }],
  }),
  async testEnvironment(ctx) {
    const checks: AdapterEnvironmentCheck[] = [];
    try {
      const profile = accountProfile(ctx.companyId, ctx.executionTarget?.kind);
      const { PATH, SystemRoot, HTTPS_PROXY, HTTP_PROXY, NO_PROXY } = process.env;
      const env = { ...profile.env, PATH, SystemRoot, HTTPS_PROXY, HTTP_PROXY, NO_PROXY };
      const options = { cwd: profile.home, env, timeout: 30_000, windowsHide: true };
      await runCommand("agy", ["acp", "--process-per-session", ...profile.args, "--help"], options);
      if (!(await listAntigravityModels(ctx.companyId)).some(model => model.id.startsWith("gemini-"))) {
        throw new Error(`No Gemini models were listed. Sign in with node scripts/local/antigravity.mjs login ${ctx.companyId}.`);
      }
      checks.push({ code: "antigravity_google_account_ready", level: "info", message: "Antigravity CLI listed Gemini models using the studio's local profile." });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const message = code === "ENOENT"
        ? "Install the Google Antigravity CLI (`agy`) on the Paperclip host and make it available on PATH."
        : typeof code === "number" || code === "ETIMEDOUT" || (error as { killed?: boolean }).killed
          ? `Antigravity could not list models. Check the CLI version and run node scripts/local/antigravity.mjs login ${ctx.companyId}.`
          : error instanceof Error ? error.message : "Antigravity setup check failed.";
      checks.push({ code: "antigravity_setup_required", level: "error", message });
    }
    return { adapterType, status: checks[0]?.level === "error" ? "fail" : "pass", testedAt: new Date().toISOString(), checks };
  },
  async execute(ctx) {
    const target = readAdapterExecutionTarget({
      executionTarget: ctx.executionTarget,
      legacyRemoteExecution: ctx.executionTransport?.remoteExecution,
    });
    const profile = accountProfile(ctx.agent.companyId, target?.kind);
    const approveAll = ctx.config.permissionMode === "approve-all";
    const workspaceWrites = ctx.config.permissionMode === "approve-workspace";
    if (workspaceWrites) {
      const directory = path.join(profile.home, ".gemini", "antigravity-cli", workspaceProfile);
      const settings = path.join(directory, "settings.json");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (!statSync(settings, { throwIfNoEntry: false })) {
        writeFileSync(settings, workspaceSettings, { flag: "wx", mode: 0o600 });
      }
      if (readFileSync(settings, "utf8") !== workspaceSettings) {
        throw new Error("The managed Antigravity workspace settings have changed. Restore the Paperclip profile before running this agent.");
      }
    }
    const env = Object.fromEntries(Object.entries(parseObject(ctx.config.env)).filter(([key]) => !accountEnvKeys.test(key)));
    if (workspaceWrites && process.platform === "darwin") {
      const workspace = parseObject(ctx.context.paperclipWorkspace);
      const agentHome = workspace.agentHomeForPermissions ?? workspace.agentHome;
      if (workspace.workspaceId && typeof workspace.cwd === "string" &&
          path.isAbsolute(workspace.cwd) && workspace.cwd !== agentHome) {
        const workDir = path.join(workspace.cwd, "work");
        if (lstatSync(workDir, { throwIfNoEntry: false })?.isDirectory()) {
          // Antigravity's macOS terminal sandbox makes its process temp root writable.
          // Use the registered scratch directory and leave Paperclip's run scratch intact.
          env.TMPDIR = path.join(realpathSync(workspace.cwd), "work");
        }
      }
    }
    const servers = ctx.runtimeMcp?.getServers() ?? [];
    const taskServer = allowsAntigravityTaskTools(ctx.config.permissionMode) &&
      servers.find(server => server.connectionId === ANTIGRAVITY_TASK_MCP_CONNECTION);
    const imageDirectory = ctx.config.antigravityImageAttachments === true && !workspaceWrites && !profile.args.length
      ? path.join(profile.home, ".gemini", "antigravity-cli", "brain")
      : undefined;
    const binding = taskServer ? openAntigravityTaskServer(ctx.runId, imageDirectory) : null;
    try {
      let runtimeMcp = ctx.runtimeMcp;
      let context = ctx.context;
      if (binding && taskServer) {
        const url = new URL(taskServer.url);
        url.searchParams.set("namespace", binding.name);
        const boundServers = servers.map(server => server === taskServer
          ? { ...server, name: binding.name, url: url.toString(), loadToolsEagerly: true }
          : server);
        runtimeMcp = { getServers: () => boundServers };
        context = {
          ...context,
          paperclipTaskToolGuidance: [
            "Call the assigned Paperclip MCP tools directly by their names below when offered.",
            `Read the task with mcp_${binding.name}_get_task_context and mcp_${binding.name}_get_task_history. Check out the task with mcp_${binding.name}_start_task.`,
            `Post progress with mcp_${binding.name}_report_progress and save long reports with mcp_${binding.name}_write_document.`,
            ...(imageDirectory ? [
              `Attach generated images before finishing with mcp_${binding.name}_attach_image. Pass the basename returned by the built-in image generator, not its absolute path.`,
            ] : []),
            `Hand off with mcp_${binding.name}_request_review when human review is required, or mcp_${binding.name}_finish_task when permitted. Include a concise summary.`,
            "Use these tools even when the assignment requires read-only workspace access. The tool server provides no MCP resources to list. Shell or HTTP commands cannot update the task from the workspace sandbox.",
          ].join(" "),
        };
      }
      return await executeAcpx({
        ...ctx,
        ...(binding && imageDirectory ? {
          onLog: async (stream, chunk) => {
            if (stream === "stdout") binding.observeSession(chunk);
            await ctx.onLog(stream, chunk);
          },
        } : {}),
        context,
        runtimeMcp,
        config: {
          ...ctx.config,
          agent: "antigravity",
          agentCommand: [
            "agy", "acp", "--process-per-session",
            ...(approveAll ? ["--dangerously-skip-permissions"] : []),
            ...(workspaceWrites ? ["--sandbox", "--cli_dir_name", workspaceProfile] : []),
            ...profile.args.map(shellQuote),
          ].join(" "),
          stateDir: undefined,
          warmHandleIdleMs: 0,
          permissionMode: approveAll ? "approve-all" : ctx.config.permissionMode === "deny-all" || ctx.config.permissionMode === "request-approval"
            ? "deny-all" : "approve-reads",
          antigravityRequestApproval: ctx.config.permissionMode === "request-approval",
          antigravityWorkspaceWrites: workspaceWrites,
          nonInteractivePermissions: "deny",
          env: { ...env, ...profile.env },
        },
      });
    } finally {
      binding?.close();
    }
  },
};
