import type { AdapterExecutionContext } from "@paperclipai/adapter-utils";
import type { AcpxEngineExecutorOptions } from "@paperclipai/adapter-utils/acpx-engine/execute";
import { parseAcpxStdoutLine } from "@paperclipai/adapter-utils/acpx-engine/ui";
import { describe, expect, it, vi } from "vitest";
import { resolveAntigravityPermission, waitForAntigravityPermission } from "./antigravity-permission-bridge.js";

const admin = { type: "user", isInstanceAdmin: true, userId: "admin" } as const;
const companyId = "company";
const request: Parameters<NonNullable<AcpxEngineExecutorOptions["onPermissionRequest"]>>[1] = {
  sessionId: "session",
  inferredKind: "other",
  raw: {
    sessionId: "session",
    toolCall: { toolCallId: "tool", title: "Run Paperclip finish task" },
    options: [
      { kind: "allow_once", optionId: "allow", name: "Allow this tool call" },
      { kind: "allow_always", optionId: "always", name: "Always allow" },
      { kind: "reject_once", optionId: "deny", name: "Deny this tool call" },
    ],
  },
};

function begin(runId: string) {
  const abort = new AbortController();
  const onLog = vi.fn<AdapterExecutionContext["onLog"]>().mockResolvedValue(undefined);
  const ctx = { runId, agent: { companyId }, signal: abort.signal, onLog } as unknown as AdapterExecutionContext;
  const outcome = waitForAntigravityPermission(ctx, request, { signal: abort.signal });
  const entry = parseAcpxStdoutLine(onLog.mock.calls[0]![1], "2026-11-28T00:00:00Z")[0];
  if (entry?.kind !== "runtime_request") throw new Error("Expected a Paperclip approval card");
  const input = { companyId, runId, requestId: entry.requestId, actor: admin, audit: vi.fn().mockResolvedValue(undefined) };
  return { abort, entry, input, onLog, outcome };
}

describe("Antigravity approval bridge", () => {
  it("uses the Paperclip card and delivers a single, audited approval", async () => {
    const run = begin("allow");
    expect(run.entry.choices.map(choice => choice.key)).toEqual(["accept", "decline", "cancel"]);
    await expect(resolveAntigravityPermission({ ...run.input, action: "accept_for_session" })).resolves.toBe("invalid");
    await expect(resolveAntigravityPermission({ ...run.input, companyId: "different", action: "accept" })).resolves.toBe("stale");
    await expect(resolveAntigravityPermission({
      ...run.input, action: "accept", actor: { ...admin, isInstanceAdmin: false },
    })).rejects.toThrow("native_runtime_request_resolver_denied");
    await expect(Promise.all([
      resolveAntigravityPermission({ ...run.input, action: "accept" }),
      resolveAntigravityPermission({ ...run.input, action: "decline" }),
    ])).resolves.toEqual(["accepted", "stale"]);
    await expect(run.outcome).resolves.toEqual({ outcome: "allow_once" });
    expect(run.input.audit).toHaveBeenCalledExactlyOnceWith("accept");
  });

  it("delivers a denial and rejects replay", async () => {
    const run = begin("deny");
    await expect(resolveAntigravityPermission({ ...run.input, action: "decline" })).resolves.toBe("accepted");
    await expect(run.outcome).resolves.toEqual({ outcome: "reject_once" });
    await expect(resolveAntigravityPermission({ ...run.input, action: "accept" })).resolves.toBe("stale");
    expect(parseAcpxStdoutLine(run.onLog.mock.calls.at(-1)![1], "2026-11-28T00:00:00Z")[0])
      .toMatchObject({ kind: "runtime_request", status: "cancelled", resolvedAction: "decline" });
  });

  it("fails closed if a run is cancelled while the decision audit is in flight", async () => {
    const run = begin("cancel");
    let finishAudit!: () => void;
    const audit = new Promise<void>(resolve => { finishAudit = resolve; });
    const vote = resolveAntigravityPermission({ ...run.input, action: "accept", audit: () => audit });
    run.abort.abort();
    finishAudit();
    await expect(vote).resolves.toBe("stale");
    await expect(run.outcome).resolves.toEqual({ outcome: "cancel" });
  });
});
