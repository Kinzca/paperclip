import type { AdapterExecutionTimeoutMetadata } from "./types.js";

export type RunDeadlineExtensionOutcome =
  | "extended"
  | "unlimited"
  | "timeout_extension_denied"
  | "timeout_extension_expired";

type GraceReason = Extract<RunDeadlineExtensionOutcome, "timeout_extension_denied" | "timeout_extension_expired">;

export interface RunDeadlineSnapshot {
  startedAtMs: number;
  deadlineAtMs: number | null;
  initialTimeoutSec: number;
  effectiveTimeoutSec: number;
  timeoutConfigured: boolean;
  unlimited: boolean;
  expired: boolean;
  disposed: boolean;
  lastActivityAtMs: number | null;
  activityCount: number;
  extensionsGranted: number;
  lastExtensionOutcome: RunDeadlineExtensionOutcome | null;
}

export interface RunDeadlineControllerOptions {
  timeoutSec: number;
  leadSec?: number;
  maxExtensions?: number;
  approachingWarningEnabled?: boolean;
  onApproachingTimeout?: (snapshot: RunDeadlineSnapshot) => void;
  onBeforeExpire?: (snapshot: RunDeadlineSnapshot) => void;
  onExpire: (snapshot: RunDeadlineSnapshot) => void;
  onSoftWrapUp?: (input: { graceSec: number; reason: GraceReason }) => void;
  now?: () => number;
  setTimeout?: typeof globalThis.setTimeout;
  clearTimeout?: typeof globalThis.clearTimeout;
}

export interface RunDeadlineController {
  snapshot(): RunDeadlineSnapshot;
  recordActivity(atMs?: number): void;
  extendDeadline(extraSec: number): RunDeadlineSnapshot;
  makeUnlimited(): RunDeadlineSnapshot;
  denyAndGraceTerminate(graceSec: number, reason?: GraceReason): RunDeadlineSnapshot;
  dispose(): void;
}

export function createRunDeadlineController(options: RunDeadlineControllerOptions): RunDeadlineController {
  const now = options.now ?? Date.now;
  const schedule = options.setTimeout ?? globalThis.setTimeout;
  const cancel = options.clearTimeout ?? globalThis.clearTimeout;
  const initialTimeoutSec = Math.max(0, options.timeoutSec);
  const startedAtMs = now();
  const state: RunDeadlineSnapshot = {
    startedAtMs,
    initialTimeoutSec,
    effectiveTimeoutSec: initialTimeoutSec,
    deadlineAtMs: initialTimeoutSec > 0 ? startedAtMs + initialTimeoutSec * 1000 : null,
    timeoutConfigured: initialTimeoutSec > 0,
    unlimited: initialTimeoutSec <= 0,
    expired: false,
    disposed: false,
    lastActivityAtMs: null,
    activityCount: 0,
    extensionsGranted: 0,
    lastExtensionOutcome: null,
  };
  const snapshot = () => ({ ...state });
  const maxExtensions = options.maxExtensions ?? 0;
  const requestedLead = options.leadSec ?? 180;
  const leadSec = initialTimeoutSec > requestedLead ? requestedLead
    : initialTimeoutSec < 4 ? Math.max(0.1, initialTimeoutSec * 0.25)
    : Math.max(1, Math.min(requestedLead, Math.floor(initialTimeoutSec * 0.25)));
  let warning: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  // Node clamps oversized timer delays to 1 ms. Schedule distant deadlines in chunks.
  function scheduleAt(atMs: number, fire: () => void, remember: (timer: ReturnType<typeof setTimeout>) => void) {
    const delay = atMs - now();
    remember(schedule(delay > 2_147_483_647 ? () => scheduleAt(atMs, fire, remember) : fire,
      Math.min(2_147_483_647, Math.max(0, Math.ceil(delay)))));
  }

  function clearTimers() {
    generation++;
    if (warning !== undefined) cancel(warning);
    if (expiry !== undefined) cancel(expiry);
    warning = expiry = undefined;
  }

  function expire() {
    state.expired = true;
    clearTimers();
    options.onExpire(snapshot());
  }

  function armDeadline() {
    if (state.deadlineAtMs === null) return;
    if (options.onApproachingTimeout && options.approachingWarningEnabled !== false &&
        requestedLead > 0 && (maxExtensions === 0 || state.extensionsGranted < maxExtensions)) {
      scheduleAt(state.deadlineAtMs - leadSec * 1000,
        () => options.onApproachingTimeout?.(snapshot()), (timer) => { warning = timer; });
    }
    scheduleAt(state.deadlineAtMs, () => {
      const currentGeneration = generation;
      options.onBeforeExpire?.(snapshot());
      if (generation === currentGeneration) expire();
    }, (timer) => { expiry = timer; });
  }

  armDeadline();
  return {
    snapshot,
    recordActivity(atMs = now()) {
      state.lastActivityAtMs = Math.max(state.lastActivityAtMs ?? atMs, atMs);
      state.activityCount++;
    },
    extendDeadline(extraSec) {
      if (!Number.isFinite(extraSec) || extraSec <= 0) throw new RangeError("Extension seconds must be finite and positive");
      if (state.expired || state.disposed || state.unlimited) return snapshot();
      clearTimers();
      state.deadlineAtMs = Math.max(now(), state.deadlineAtMs!) + extraSec * 1000;
      state.effectiveTimeoutSec = (state.deadlineAtMs - startedAtMs) / 1000;
      state.extensionsGranted++;
      state.lastExtensionOutcome = "extended";
      armDeadline();
      return snapshot();
    },
    makeUnlimited() {
      if (state.expired || state.disposed) return snapshot();
      clearTimers();
      state.unlimited = true;
      state.timeoutConfigured = false;
      state.deadlineAtMs = null;
      state.effectiveTimeoutSec = 0;
      state.lastExtensionOutcome = "unlimited";
      return snapshot();
    },
    denyAndGraceTerminate(graceSec, reason = "timeout_extension_denied") {
      if (state.expired || state.disposed) return snapshot();
      clearTimers();
      const grace = Math.max(0, graceSec);
      state.lastExtensionOutcome = reason;
      scheduleAt(now() + grace * 1000, expire, (timer) => { expiry = timer; });
      options.onSoftWrapUp?.({ graceSec: grace, reason });
      return snapshot();
    },
    dispose() {
      if (state.disposed) return;
      clearTimers();
      state.disposed = true;
    },
  };
}

export function readRunDeadlineTimeoutMetadata(snapshot: RunDeadlineSnapshot, timedOut: boolean): AdapterExecutionTimeoutMetadata | undefined {
  if (!timedOut && snapshot.lastExtensionOutcome === null) return undefined;
  return {
    initialTimeoutSec: snapshot.initialTimeoutSec,
    effectiveTimeoutSec: snapshot.effectiveTimeoutSec,
    extensionsGranted: snapshot.extensionsGranted,
    unlimited: snapshot.unlimited,
    extensionOutcome: snapshot.lastExtensionOutcome,
  };
}

export function formatRunDeadlineTimeout(metadata: AdapterExecutionTimeoutMetadata): string {
  if (metadata.extensionOutcome === "timeout_extension_denied") return "Stopped after timeout extension was denied and the wrap-up period ended";
  if (metadata.extensionOutcome === "timeout_extension_expired") return "Stopped after the timeout extension request and wrap-up period expired";
  return `Timed out after ${metadata.effectiveTimeoutSec}s`;
}
