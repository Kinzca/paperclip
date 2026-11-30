import { describe, expect, it } from "vitest";
import { resolveAdapterExecutionTargetTimeout } from "@paperclipai/adapter-utils/execution-target";
import {
  buildHeartbeatRunStopMetadata,
  mergeHeartbeatRunStopMetadata,
  resolveHeartbeatRunTimeoutPolicy,
} from "./heartbeat-stop-metadata.js";

describe("heartbeat stop metadata", () => {
  it("keeps local coding adapters at no timeout by default", () => {
    for (const adapterType of [
      "codex_local",
      "claude_local",
      "cursor",
      "gemini_local",
      "opencode_local",
      "pi_local",
      "process",
    ]) {
      expect(resolveHeartbeatRunTimeoutPolicy(adapterType, {})).toEqual({
        effectiveTimeoutSec: 0,
        timeoutConfigured: false,
        timeoutSource: "default",
      });
    }
  });

  it("preserves an explicit unlimited timeout for Hermes and process adapters", () => {
    for (const adapterType of ["hermes_local", "process"]) {
      expect(resolveHeartbeatRunTimeoutPolicy(adapterType, { timeoutSec: 0 })).toMatchObject({
        effectiveTimeoutSec: 0, timeoutConfigured: false,
      });
    }
  });

  it.each([
    { outcome: "timed_out", extensionOutcome: "timeout_extension_denied", stopReason: "timeout_extension_denied" },
    { outcome: "timed_out", extensionOutcome: "timeout_extension_expired", stopReason: "timeout_extension_expired" },
    { outcome: "succeeded", extensionOutcome: "extended", stopReason: "completed" },
  ] as const)("keeps $extensionOutcome metadata for a $outcome run", ({ outcome, extensionOutcome, stopReason }) => {
    const timeoutMetadata = { initialTimeoutSec: 30, effectiveTimeoutSec: 90, extensionsGranted: 1, unlimited: false, extensionOutcome };
    const result = mergeHeartbeatRunStopMetadata({}, buildHeartbeatRunStopMetadata({
      adapterType: "process", adapterConfig: { timeoutSec: 30 }, outcome, errorCode: extensionOutcome, timeoutMetadata,
    }));
    expect(result).toMatchObject({ timeoutMetadata, effectiveTimeoutSec: 90, stopReason, timeoutFired: outcome === "timed_out" });
  });

  it("records configured timeout policy and timeout stop reason", () => {
    const metadata = buildHeartbeatRunStopMetadata({
      adapterType: "codex_local",
      adapterConfig: { timeoutSec: 45 },
      outcome: "timed_out",
      errorCode: "timeout",
      errorMessage: "Timed out after 45s",
    });

    expect(metadata).toEqual({
      effectiveTimeoutSec: 45,
      timeoutConfigured: true,
      timeoutSource: "config",
      stopReason: "timeout",
      timeoutFired: true,
    });
  });

  it.each([
    { target: "sandbox", configured: undefined, seconds: 14400, source: "sandbox_default", explicit: false },
    { target: "sandbox", configured: 0, seconds: 14400, source: "sandbox_default", explicit: false },
    { target: "sandbox", configured: 90, seconds: 90, source: "configured", explicit: true },
    { target: "sandbox", configured: 0.5, seconds: 0.5, source: "configured", explicit: true },
    { target: "sandbox", configured: -1, seconds: 0, source: "configured", explicit: true },
    { target: "local", configured: 0, seconds: 0, source: "unlimited", explicit: false },
  ])("retains the resolved $target timeout for config $configured", ({ target, configured, seconds, source, explicit }) => {
    const adapterExecutionTimeout = resolveAdapterExecutionTargetTimeout(
      target === "sandbox" ? { kind: "remote", transport: "sandbox", remoteCwd: "/workspace" } : { kind: "local" },
      configured,
    );
    const result = mergeHeartbeatRunStopMetadata(
      { adapterExecutionTimeout, summary: "retained", executionCancellation: { state: "unconfirmed" } },
      buildHeartbeatRunStopMetadata({
        adapterType: "claude_local", adapterConfig: { timeoutSec: configured }, outcome: "timed_out",
      }),
    );
    expect(result).toMatchObject({
      effectiveTimeoutSec: seconds, timeoutSource: source, timeoutConfigured: explicit,
      stopReason: "timeout", timeoutFired: true, summary: "retained",
      executionCancellation: { state: "unconfirmed" },
    });
  });

  it.each([
    null, [], { timeoutSec: 90 }, { timeoutSec: "90", source: "configured" },
    { timeoutSec: -1, source: "configured" }, { timeoutSec: Infinity, source: "configured" },
    { timeoutSec: 90, source: "unknown" }, { timeoutSec: 90, source: "unlimited" },
    { timeoutSec: 0, source: "sandbox_default" },
  ])("falls back to config for an invalid adapter resolution: %j", (adapterExecutionTimeout) => {
    expect(mergeHeartbeatRunStopMetadata(
      { adapterExecutionTimeout },
      buildHeartbeatRunStopMetadata({ adapterType: "claude_local", adapterConfig: { timeoutSec: 45 }, outcome: "failed" }),
    )).toMatchObject({ effectiveTimeoutSec: 45, timeoutConfigured: true, timeoutSource: "config", timeoutFired: false });
  });

  it("keeps the HTTP millisecond policy internally consistent", () => {
    expect(mergeHeartbeatRunStopMetadata(
      { adapterExecutionTimeout: { timeoutSec: 90, source: "configured" } },
      buildHeartbeatRunStopMetadata({ adapterType: "http", adapterConfig: { timeoutMs: 2500 }, outcome: "failed" }),
    )).toMatchObject({ effectiveTimeoutSec: 2.5, effectiveTimeoutMs: 2500, timeoutSource: "config", timeoutFired: false });
  });

  it("distinguishes budget cancellation from manual cancellation", () => {
    expect(
      buildHeartbeatRunStopMetadata({
        adapterType: "codex_local",
        adapterConfig: {},
        outcome: "cancelled",
        errorCode: "cancelled",
        errorMessage: "Cancelled due to budget pause",
      }).stopReason,
    ).toBe("budget_paused");

    expect(
      buildHeartbeatRunStopMetadata({
        adapterType: "codex_local",
        adapterConfig: {},
        outcome: "cancelled",
        errorCode: "cancelled",
        errorMessage: "Cancelled by control plane",
      }).stopReason,
    ).toBe("cancelled");
  });

  it("records graceful interruption separately from failure", () => {
    expect(
      buildHeartbeatRunStopMetadata({
        adapterType: "codex_local",
        adapterConfig: {},
        outcome: "interrupted",
        errorCode: "server_shutdown_interrupted",
        errorMessage: "Interrupted by graceful server shutdown",
      }).stopReason,
    ).toBe("interrupted");
  });

  it("normalizes max-turn exhaustion stop reasons", () => {
    expect(
      buildHeartbeatRunStopMetadata({
        adapterType: "claude_local",
        adapterConfig: {},
        outcome: "failed",
        errorCode: "turn_limit_exhausted",
        errorMessage: "turn limit reached",
      }).stopReason,
    ).toBe("max_turns_exhausted");

    const merged = mergeHeartbeatRunStopMetadata(
      { stopReason: "turn_limit_exhausted" },
      buildHeartbeatRunStopMetadata({
        adapterType: "claude_local",
        adapterConfig: {},
        outcome: "failed",
        errorCode: "adapter_failed",
      }),
    );
    expect(merged.stopReason).toBe("max_turns_exhausted");
  });

  it("prioritizes succeeded outcome over inconsistent max-turn error metadata", () => {
    expect(
      buildHeartbeatRunStopMetadata({
        adapterType: "claude_local",
        adapterConfig: {},
        outcome: "succeeded",
        errorCode: "max_turns_exhausted",
      }).stopReason,
    ).toBe("completed");
  });

  it("preserves existing result fields when merging stop metadata", () => {
    const result = mergeHeartbeatRunStopMetadata(
      { summary: "done" },
      buildHeartbeatRunStopMetadata({
        adapterType: "openclaw_gateway",
        adapterConfig: {},
        outcome: "succeeded",
      }),
    );

    expect(result).toMatchObject({
      summary: "done",
      stopReason: "completed",
      effectiveTimeoutSec: 120,
      timeoutConfigured: true,
      timeoutSource: "default",
      timeoutFired: false,
    });
  });
});
