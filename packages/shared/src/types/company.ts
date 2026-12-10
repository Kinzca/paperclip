import { isAgentStatusInvokable } from "../agent-eligibility.js";
import type {
  CompanyStatus,
  IssueThreadInteractionKind,
  IssueThreadInteractionResolverPolicy,
  PauseReason,
} from "../constants.js";

export interface InteractionResolverKindGovernance {
  defaultPolicy?: IssueThreadInteractionResolverPolicy;
  cap?: IssueThreadInteractionResolverPolicy;
}

export type InteractionResolverGovernance = Partial<
  Record<IssueThreadInteractionKind, InteractionResolverKindGovernance>
> & { executiveProxy?: ExecutiveProxyConfig };

export interface Company {
  id: string;
  name: string;
  description: string | null;
  /** Shared guidance appended to every agent run in this organization. */
  agentInstructions?: string;
  status: CompanyStatus;
  pauseReason: PauseReason | null;
  pausedAt: Date | null;
  issuePrefix: string;
  issueCounter: number;
  budgetMonthlyCents: number;
  spentMonthlyCents: number;
  defaultResponsibleUserId: string | null;
  requireBoardApprovalForNewAgents: boolean;
  interactionResolverGovernance: InteractionResolverGovernance;
  feedbackDataSharingEnabled: boolean;
  feedbackDataSharingConsentAt: Date | null;
  feedbackDataSharingConsentByUserId: string | null;
  feedbackDataSharingTermsVersion: string | null;
  logoAssetId: string | null;
  logoUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Stored in companies.interactionResolverGovernance; no schema migration. */
export interface ExecutiveProxyConfig {
  enabled?: boolean;
  proxyAgentId?: string | null;
  maxProxyAttempts?: number;
  autoHandleFailures?: boolean;
  autoHandleBlocked?: boolean;
  autoArchiveStaleBlockedRoutines?: boolean;
  autoRouteL1Interactions?: boolean;
  filterNonTopLevelUpdates?: boolean;
}

export interface ExecutiveProxyAttention {
  handlingState: "proxy_handling" | "escalated_to_board" | "direct_board";
  decisionTier: "L1" | "L2";
  handlingAgentId: string | null;
  recoveryActionId?: string | null;
  proxyAttemptCount?: number;
  proxyMaxAttempts?: number;
  escalatedAt?: string | Date | null;
  escalationReason?: string | null;
}

export function resolveExecutiveProxyConfig(governance?: InteractionResolverGovernance | null): Required<ExecutiveProxyConfig> {
  const config = governance?.executiveProxy;
  return {
    enabled: config?.enabled ?? false,
    proxyAgentId: config?.proxyAgentId ?? null,
    maxProxyAttempts: config?.maxProxyAttempts ?? 2,
    autoHandleFailures: config?.autoHandleFailures ?? true,
    autoHandleBlocked: config?.autoHandleBlocked ?? true,
    autoArchiveStaleBlockedRoutines: config?.autoArchiveStaleBlockedRoutines ?? true,
    autoRouteL1Interactions: config?.autoRouteL1Interactions ?? true,
    filterNonTopLevelUpdates: config?.filterNonTopLevelUpdates ?? true,
  };
}

/** Callers supply a company-scoped, freshly loaded agent; missing agents fail closed. */
export function isExecutiveProxyActive(
  governance: InteractionResolverGovernance | null | undefined,
  agent: { id: string; status: string } | null | undefined,
): boolean {
  const config = resolveExecutiveProxyConfig(governance);
  return config.enabled && !!config.proxyAgentId && agent?.id === config.proxyAgentId
    && isAgentStatusInvokable(agent.status);
}
