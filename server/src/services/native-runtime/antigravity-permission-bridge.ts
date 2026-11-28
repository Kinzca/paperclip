import { randomUUID } from "node:crypto";
import type { AcpxEngineExecutorOptions } from "@paperclipai/adapter-utils/acpx-engine/execute";
import {
  assertNativeRuntimeRequestResolverAuthorized,
  type NativeRuntimeRequestResolver,
} from "./runtime-request-resolution-authority.js";

type PermissionHandler = NonNullable<AcpxEngineExecutorOptions["onPermissionRequest"]>;
type Decision = NonNullable<Awaited<ReturnType<PermissionHandler>>>;
type Choice = "accept" | "decline" | "cancel";

type Pending = {
  companyId: string;
  choices: ReadonlyMap<Choice, Decision>;
  signal: AbortSignal;
  claiming: boolean;
  settle: (action: Choice) => void;
};

const pending = new Map<string, Map<string, Pending>>();
const APPROVAL_TIMEOUT_MS = 120_000;
const MAX_PENDING_PER_RUN = 8;

export const waitForAntigravityPermission: PermissionHandler = async (
  ctx, request, { signal: providerSignal },
) => {
  const lifetime = AbortSignal.timeout(APPROVAL_TIMEOUT_MS);
  const signal = AbortSignal.any(
    ctx.signal ? [ctx.signal, providerSignal, lifetime] : [providerSignal, lifetime],
  );
  if (signal.aborted) return { outcome: "cancel" };
  const call = request.raw.toolCall;
  const options = request.raw.options;
  if (!call?.toolCallId || !call.title?.trim() || call.title.length > 4_000 || !Array.isArray(options)
    || options.length > 32 || new Set(options.map(option => option.kind)).size !== options.length
    || new Set(options.map(option => option.optionId)).size !== options.length) {
    return { outcome: "cancel" };
  }
  const choices = new Map<Choice, Decision>();
  if (options.some(option => option.kind === "allow_once")) {
    choices.set("accept", { outcome: "allow_once" });
  }
  if (options.some(option => option.kind === "reject_once")) {
    choices.set("decline", { outcome: "reject_once" });
  }
  choices.set("cancel", { outcome: "cancel" });
  const labels = { accept: "Allow once", decline: "Deny", cancel: "Cancel" };
  const requestId = randomUUID();
  const runRequests = pending.get(ctx.runId) ?? new Map<string, Pending>();
  if (runRequests.size >= MAX_PENDING_PER_RUN) return { outcome: "cancel" };

  const publish = (status: "pending" | "resolved" | "expired" | "cancelled", action?: Choice) =>
    ctx.onLog("stdout", JSON.stringify({
      type: "acpx.permission_approval",
      requestId,
      status,
      prompt: call.title,
      choices: [...choices.keys()].map(key => ({ key, label: labels[key] })),
      action,
    }) + "\n");

  type Answer = Choice | "expired" | "cancelled";
  let settle!: (action: Answer) => void;
  const answer = new Promise<Answer>(resolve => { settle = resolve; });
  const abort = () => settle(lifetime.aborted ? "expired" : "cancelled");
  const entry: Pending = {
    companyId: ctx.agent.companyId,
    choices,
    signal,
    claiming: false,
    settle,
  };
  signal.addEventListener("abort", abort, { once: true });
  runRequests.set(requestId, entry);
  pending.set(ctx.runId, runRequests);
  try {
    await publish("pending");
    const action = await answer;
    runRequests.delete(requestId);
    if (action === "cancelled" || action === "expired" || signal.aborted) {
      await publish(action === "expired" ? "expired" : "cancelled");
      return { outcome: "cancel" };
    }
    await publish("resolved", action);
    return signal.aborted ? { outcome: "cancel" } : choices.get(action)!;
  } finally {
    signal.removeEventListener("abort", abort);
    runRequests.delete(requestId);
    if (runRequests.size === 0) pending.delete(ctx.runId);
  }
};

export async function resolveAntigravityPermission(input: {
  companyId: string;
  runId: string;
  requestId: string;
  actor: NativeRuntimeRequestResolver;
  action: unknown;
  audit: (action: Choice) => Promise<void>;
}): Promise<"accepted" | "stale" | "invalid"> {
  const entry = pending.get(input.runId)?.get(input.requestId);
  if (!entry || entry.companyId !== input.companyId || entry.claiming || entry.signal.aborted) return "stale";
  assertNativeRuntimeRequestResolverAuthorized({
    companyId: input.companyId,
    runId: input.runId,
    requestId: input.requestId,
    requestKind: "permission_approval",
    turnId: input.requestId,
    resolverPolicy: "instance_admin",
  }, input.actor);
  const { action } = input;
  if ((action !== "accept" && action !== "decline" && action !== "cancel")
    || !entry.choices.has(action)) return "invalid";

  entry.claiming = true;
  try {
    await input.audit(action);
    if (entry.signal.aborted || pending.get(input.runId)?.get(input.requestId) !== entry) return "stale";
    entry.settle(action);
    return "accepted";
  } catch (error) {
    entry.claiming = false;
    throw error;
  }
}
