import { and, eq, inArray } from "drizzle-orm";
import { agents, type Db } from "@paperclipai/db";
import { listAntigravityModels } from "../adapters/antigravity-local.js";
import { supportsIssueAdapterSwitch } from "../adapters/registry.js";
import { sharedLocalAdapterConfig } from "./heartbeat/model-quota-fallback.js";
import { unprocessable } from "../errors.js";

type Assignee = Pick<typeof agents.$inferSelect, "companyId" | "adapterType">;
type Overrides = { adapterType?: string | null; adapterConfig?: Record<string, unknown> | null } | null | undefined;

export function effectiveIssueAdapterType(adapterType: string, overrides: Overrides): string {
  return (typeof overrides?.adapterType === "string" && overrides.adapterType.trim()) || adapterType;
}

export function agentForIssueAdapter(agent: typeof agents.$inferSelect, adapterType: string): typeof agents.$inferSelect {
  if (adapterType === agent.adapterType) return agent;
  const { aiConnection: _sourceConnection, modelFallbacks: _sourceFallbacks, ...runtimeConfig } = agent.runtimeConfig ?? {};
  const adapterConfig = sharedLocalAdapterConfig(agent.adapterConfig, adapterType);
  if (adapterType === "antigravity_local") adapterConfig.permissionMode = "approve-paperclip";
  if (adapterType === "gemini_local") adapterConfig.permissionMode = "approve-reads";
  if (adapterType === "claude_local") adapterConfig.dangerouslySkipPermissions = false;
  // Only portable environment settings travel to another provider's CLI.
  const env = agent.adapterConfig.env;
  if (env && typeof env === "object" && !Array.isArray(env)) {
    adapterConfig.env = Object.fromEntries(Object.entries(env).filter(([key]) =>
      /^(LANG|LANGUAGE|LC_[A-Z_]+|TZ|https?_proxy|no_proxy)$/i.test(key)));
  }
  return { ...agent, adapterType, adapterConfig, runtimeConfig };
}

export async function issueModelOverrideError(assignee: Assignee, overrides: Overrides): Promise<string | null> {
  const adapterType = effectiveIssueAdapterType(assignee.adapterType, overrides);
  if (adapterType !== assignee.adapterType && !supportsIssueAdapterSwitch(adapterType)) {
    return `Adapter ${adapterType} is not a registered model-capable local adapter`;
  }
  const config = overrides?.adapterConfig;
  if (adapterType !== assignee.adapterType && Object.keys(config ?? {}).some(key =>
    !["model", "modelReasoningEffort", "reasoningEffort", "effort", "thinking", "variant", "fastMode"].includes(key))) {
    return "Cross-adapter task overrides only support model, effort and fast mode.";
  }
  if (!config || !Object.keys(config).length) return null;
  const { model } = config;
  if (model !== undefined && (typeof model !== "string" || !model.trim() || model !== model.trim())) {
    return "Task model override must be a non-empty model ID";
  }
  if (adapterType !== "antigravity_local") return null;
  if (Object.keys(config).some(key => key !== "model")) {
    return "Antigravity task overrides only support model. Clear the override to inherit the agent configuration.";
  }
  if (typeof model !== "string") return null;
  try {
    if ((await listAntigravityModels(assignee.companyId)).some(entry => entry.id === model)) return null;
  } catch {
    return "The Antigravity model catalog is unavailable. Check the company account or clear the override to inherit the agent model.";
  }
  return `Model ${model} is unavailable for the Antigravity assignee. Choose a model from its catalog or clear the override.`;
}

export async function assertIssueModelOverride(
  db: Pick<Db, "select">,
  companyId: string,
  agentId: string | null | undefined,
  overrides: Overrides,
  previousAgentId?: string | null,
) {
  if (!overrides?.adapterType?.trim() && !Object.keys(overrides?.adapterConfig ?? {}).length) return;
  if (!agentId) throw unprocessable("Task model overrides require an agent assignee");
  const rows = await db.select({ id: agents.id, companyId: agents.companyId, adapterType: agents.adapterType })
    .from(agents).where(and(eq(agents.companyId, companyId), inArray(agents.id, previousAgentId
      ? [agentId, previousAgentId] : [agentId])));
  const assignee = rows.find(agent => agent.id === agentId);
  if (!assignee) throw unprocessable("Task model overrides require an agent assignee in this company");
  const previous = rows.find(agent => agent.id === previousAgentId);
  const error = previous && previous.adapterType !== assignee.adapterType
    ? "When changing adapters, clear the previous task override or explicitly choose a model for the new assignee."
    : await issueModelOverrideError(assignee, overrides);
  if (error) throw unprocessable(error, { code: "invalid_assignee_model_override", adapterType: assignee.adapterType });
}
