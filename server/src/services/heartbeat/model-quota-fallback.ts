import type { agents, heartbeatRuns } from "@paperclipai/db";
import type { AgentModelFallback } from "@paperclipai/shared";
import { resolveDeploymentMode } from "../../config-file.js";
import { parseObject } from "../../adapters/utils.js";
import { hasConversationContinuationPolicy } from "../conversation-continuation.js";

type Agent = typeof agents.$inferSelect;
type Run = typeof heartbeatRuns.$inferSelect;
type ModelFallback = Omit<AgentModelFallback, "adapterType"> & {
  adapterType: string;
  primaryAdapterType: string;
  primaryModel: string | null;
  index: number;
};

export const MODEL_QUOTA_FALLBACK_REASON = "model_quota_fallback";

const SHARED_ADAPTER_FIELDS = [
  "cwd", "workspaceStrategy", "instructionsFilePath", "instructionsBundleMode",
  "instructionsRootPath", "instructionsEntryFile", "agentsMdPath",
  "promptTemplate", "paperclipSkillSync", "timeoutSec", "graceSec",
] as const;

export function sharedLocalAdapterConfig(source: Record<string, unknown>, target: string) {
  const config = Object.fromEntries(SHARED_ADAPTER_FIELDS.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
  if (target === "codex_local") {
    config.dangerouslyBypassApprovalsAndSandbox = false;
    config.extraArgs = ["-c", 'approval_policy="never"', "-c", "sandbox_workspace_write.network_access=false"];
  }
  if (target === "antigravity_local") config.permissionMode = "deny-all";
  return config;
}

function policy(agent: Agent): AgentModelFallback[] {
  const entries = agent.runtimeConfig?.modelFallbacks;
  return Array.isArray(entries) ? entries : [];
}

export function readModelQuotaFallback(run: Pick<Run, "scopeKind" | "retryOfRunId" | "runnerProfileJson">): ModelFallback | undefined {
  if (run.scopeKind === "issue" && run.retryOfRunId) {
    return run.runnerProfileJson?.modelQuotaFallback as ModelFallback | undefined;
  }
}

export function hasReadyModelQuotaFallback(run: Pick<Run, "status" | "errorCode" | "resultJson">): boolean {
  const recovery = parseObject(run.resultJson?.executionRecovery);
  return run.status === "failed" && run.errorCode === "provider_quota" &&
    run.resultJson?.modelQuotaFallbackReady === true &&
    ((recovery.kind === "quota_limited" && recovery.actionOutcomes === "settled") ||
      (recovery.kind === "bootstrap" && recovery.providerWorkStarted === false));
}

export function nextModelQuotaFallback(
  run: Run,
  agent: Agent,
  currentModel: unknown,
): ModelFallback | undefined {
  if (run.runtimeMode !== "legacy" || run.scopeKind !== "issue" || !run.issueId ||
      agent.runtimeConfig?.aiConnection || agent.adapterType === "paperclip_runner" ||
      run.contextSnapshot?.interactionId || run.contextSnapshot?.goalControlRequestId ||
      run.contextSnapshot?.externalChat || run.contextSnapshot?.issueAdapterOverride ||
      hasConversationContinuationPolicy(run.resultJson)) return undefined;

  const current = readModelQuotaFallback(run);
  const primaryAdapterType = current?.primaryAdapterType ?? agent.adapterType;
  const primaryModel = current ? current.primaryModel : typeof currentModel === "string" ? currentModel : null;
  const entries = policy(agent);
  for (let index = (current?.index ?? -1) + 1; index < entries.length; index++) {
    const entry = entries[index]!;
    const adapterType = entry.adapterType ?? primaryAdapterType;
    if (adapterType !== primaryAdapterType && resolveDeploymentMode() !== "local_trusted") continue;
    if (adapterType === primaryAdapterType && entry.model === primaryModel) continue;
    // Collapse an explicitly named primary adapter and the implicit one.
    if (entries.slice(0, index).some((prior) =>
      (prior.adapterType ?? primaryAdapterType) === adapterType && prior.model === entry.model)) continue;
    return { ...entry, adapterType, primaryAdapterType, primaryModel, index };
  }
}

export function agentForModelQuotaFallback(agent: Agent, fallback: ModelFallback): Agent {
  const entry = policy(agent)[fallback.index];
  if (!entry || agent.adapterType !== fallback.primaryAdapterType || agent.runtimeConfig?.aiConnection ||
      (entry.adapterType ?? agent.adapterType) !== fallback.adapterType || entry.model !== fallback.model ||
      entry.effort !== fallback.effort) {
    throw new Error("The model fallback configuration changed. Start a new run with the updated agent.");
  }

  const crossAdapter = fallback.adapterType !== agent.adapterType;
  if (crossAdapter && resolveDeploymentMode() !== "local_trusted") {
    throw new Error("A cross-adapter model fallback requires a trusted local deployment.");
  }
  const source = parseObject(agent.adapterConfig);
  // Provider authentication, launch commands and permission flags cannot be
  // interpreted by a different adapter. It gets its own local sign-in.
  const config = crossAdapter
    ? sharedLocalAdapterConfig(source, fallback.adapterType)
    : { ...source };
  config.model = fallback.model;
  if (fallback.effort) {
    const effortKey = fallback.adapterType === "codex_local" ? "modelReasoningEffort"
      : fallback.adapterType === "opencode_local" ? "variant" : "effort";
    config[effortKey] = fallback.effort;
  }
  return { ...agent, adapterType: fallback.adapterType, adapterConfig: config };
}
