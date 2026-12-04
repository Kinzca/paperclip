import { ADAPTER_AGNOSTIC_KEYS, agentModelFallbacksSchema, agentPrimaryModelBackupSchema, type BatchSwitchAgentModel, type SwitchAgentModel } from "@paperclipai/shared";
import { conflict, unprocessable } from "../errors.js";
import type { AgentConfigurationRecord } from "../lib/agent-records.js";

type ModelConfiguration = Pick<AgentConfigurationRecord, "adapterType" | "adapterConfig" | "runtimeConfig">;

const portableAdapterKeys = [
  ...ADAPTER_AGNOSTIC_KEYS.filter((key) => key !== "env"),
  "workspaceStrategy", "instructionsBundleMode", "instructionsRootPath", "instructionsEntryFile", "agentsMdPath",
];

function effortKey(adapterType: string, config: Record<string, unknown>) {
  if (adapterType === "codex_local" || (adapterType === "paperclip_runner" && (config.provider ?? "codex") === "codex")) {
    return "modelReasoningEffort";
  }
  return adapterType === "opencode_local" ? "variant" : "effort";
}

export function matchesAgentModelFilter(
  agent: Pick<ModelConfiguration, "adapterType" | "runtimeConfig">,
  filter?: BatchSwitchAgentModel["filter"],
) {
  return (!filter?.adapterType || filter.adapterType === agent.adapterType)
    && (!filter?.onlyWithFallback || (Array.isArray(agent.runtimeConfig.modelFallbacks) && agent.runtimeConfig.modelFallbacks.length > 0))
    && (!filter?.onlySwitched || Boolean(agent.runtimeConfig.primaryModelBackup))
    && (!filter?.onlyUnswitched || !agent.runtimeConfig.primaryModelBackup);
}

export function planAgentModelSwitch(agent: ModelConfiguration, request: SwitchAgentModel): ModelConfiguration {
  const runtimeConfig = { ...agent.runtimeConfig };
  const backup = agentPrimaryModelBackupSchema.safeParse(runtimeConfig.primaryModelBackup).data;
  if (runtimeConfig.primaryModelBackup !== undefined && !backup?.adapterConfig) {
    throw conflict("The original model backup is incomplete");
  }

  if (request.mode === "restore") {
    if (!backup?.adapterConfig) throw conflict("No original model backup to restore");
    delete runtimeConfig.primaryModelBackup;
    return { adapterType: backup.adapterType, adapterConfig: backup.adapterConfig, runtimeConfig };
  }

  const target = request.mode === "fallback"
    ? agentModelFallbacksSchema.safeParse(runtimeConfig.modelFallbacks).data?.[request.fallbackIndex ?? 0]
    : request;
  if (!target) throw unprocessable("The requested fallback model is not configured");

  const adapterType = target.adapterType ?? agent.adapterType;
  const source = agent.adapterConfig;
  const crossAdapter = adapterType !== agent.adapterType;
  const primaryModel = typeof source.model === "string" ? source.model : null;
  const primaryEffort = source[effortKey(agent.adapterType, source)] ?? source.reasoningEffort;
  if (!crossAdapter && target.model === primaryModel && target.effort === primaryEffort) {
    throw conflict("The requested model and effort are already configured");
  }

  if (!backup) {
    runtimeConfig.primaryModelBackup = {
      adapterType: agent.adapterType,
      model: primaryModel,
      ...(typeof primaryEffort === "string" ? { effort: primaryEffort } : {}),
      adapterConfig: source,
    };
  }
  // Cross-adapter targets use their own authentication and launch settings.
  const adapterConfig = crossAdapter
    ? Object.fromEntries(portableAdapterKeys.filter((key) => Object.hasOwn(source, key)).map((key) => [key, source[key]]))
    : { ...source };
  if (crossAdapter && adapterType === "codex_local") {
    adapterConfig.dangerouslyBypassApprovalsAndSandbox = false;
    adapterConfig.extraArgs = ["-c", 'approval_policy="never"', "-c", "sandbox_workspace_write.network_access=false"];
  }
  if (crossAdapter && adapterType === "antigravity_local") adapterConfig.permissionMode = "deny-all";
  if (adapterType === "codex_local") delete adapterConfig.effort;
  delete adapterConfig.reasoningEffort;
  const key = effortKey(adapterType, adapterConfig);
  if (target.effort === undefined) delete adapterConfig[key];
  else adapterConfig[key] = target.effort;
  adapterConfig.model = target.model;
  return { adapterType, adapterConfig, runtimeConfig };
}
