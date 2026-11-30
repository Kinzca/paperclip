// The turn sequence.
//
// `runTurn(steps)` is a plain sequence. It runs five steps in a fixed order:
// promptBuild, preTurnUsage, turnStart, eventRelay, turnFinalize. It never
// rejects: every step error becomes a typed `TurnCompletion` through the
// `turnFinalize` step. The sequence owns the wall-clock timer and the abort
// controller. It borrows the run resources; it finalizes no resource. The
// coordinator (Phase 20) settles the resources after the turn.
//
// The sequence is data, not a graph and not a state machine. The engine supplies
// each step; the sequence owns only the order, the timer, and the abort signal.
// This keeps the sequence free of the engine's private run state.

import { createRunDeadlineController, formatRunDeadlineTimeout, readRunDeadlineTimeoutMetadata } from "../deadline-controller.js";
import type { RunDeadlineController } from "../deadline-controller.js";
import type { AdapterDeadlineControl, AdapterExecutionTimeoutMetadata } from "../types.js";
import type { TurnCompletion } from "./run-contracts.js";

/**
 * A turn the site started. The sequence borrows it to cancel it on a timeout; it
 * releases nothing. The engine's `eventRelay` step reads the events and the
 * terminal result.
 */
export interface StartedTurn {
  cancel(reason: string): Promise<void>;
}

/**
 * The input the sequence hands to the one `turnFinalize` step. A `terminal`
 * input carries the turn's terminal result; an `error` input carries the step
 * error and the phase it failed in. Both carry the wall-clock timeout flag.
 */
export type TurnFinalizeInput<TTerminal> =
  | { readonly kind: "terminal"; readonly terminal: TTerminal; readonly timeoutMetadata?: AdapterExecutionTimeoutMetadata; readonly timedOut: boolean }
  | {
      readonly kind: "error";
      readonly error: unknown;
      readonly phase: "prepare_turn" | "turn";
      readonly timeoutMetadata?: AdapterExecutionTimeoutMetadata;
      readonly timedOut: boolean;
    };

/**
 * The five steps the sequence runs, plus the timer inputs. The engine implements
 * each step over its own run state. `turnFinalize` maps a terminal result or a
 * step error to a `TurnCompletion`; it must not reject, so the sequence never
 * rejects.
 */
export interface TurnSteps<TTerminal> {
  readonly signal?: AbortSignal;
  readonly deadlineControl?: AdapterDeadlineControl;
  /** The wall-clock timeout, in milliseconds, or undefined for no timeout. */
  readonly timeoutMs: number | undefined;
  /** The message the timeout cancel carries. */
  readonly timeoutMessage: string;
  /** Build the prompt and emit the run metadata. A failure here is `prepare_turn`. */
  promptBuild(signal: AbortSignal): Promise<void>;
  /** Snapshot the pre-turn usage, so this run's cost excludes earlier runs. */
  preTurnUsage(): Promise<void>;
  /** Start the turn with the run's six inputs. The sequence adds the signal and the timeout. */
  turnStart(signal: AbortSignal, timeoutMs: number | undefined): StartedTurn;
  /** Relay the turn events and return the terminal result. */
  eventRelay(turn: StartedTurn, recordActivity: () => void): Promise<TTerminal>;
  /** Map a terminal result or a step error to a `TurnCompletion`. Must not reject. */
  turnFinalize(input: TurnFinalizeInput<TTerminal>): Promise<TurnCompletion>;
}

/**
 * Run the turn sequence. It returns a `TurnCompletion` on every path and never
 * rejects. A failure before `turnStart` returns is a `prepare_turn` failure; a
 * failure after it is a `turn` failure. Only the reported phase differs.
 */
export async function runTurn<TTerminal>(steps: TurnSteps<TTerminal>): Promise<TurnCompletion> {
  const controller = new AbortController();
  let deadline: RunDeadlineController | undefined;
  let detach: (() => void) | undefined;
  const settleDeadline = () => {
    deadline?.dispose();
    detach?.();
    detach = undefined;
    const metadata = steps.deadlineControl && deadline
      ? readRunDeadlineTimeoutMetadata(deadline.snapshot(), timedOut)
      : undefined;
    return metadata ? { timeoutMetadata: metadata } : {};
  };
  let timedOut = false;
  let started: StartedTurn | null = null;
  // `turnStarted` separates a pre-turn preparation failure from a running-turn
  // failure, so `turnFinalize` reports the right phase.
  let turnStarted = false;
  let cancellation: Promise<void> | null = null;
  const cancel = () => {
    controller.abort(steps.signal?.reason);
    if (started && !cancellation) {
      cancellation = started.cancel("Paperclip operator stop");
      // The result is observed below; do not create an unhandled rejection
      // while the runtime drains its event stream.
      void cancellation.catch(() => {});
    }
  };
  steps.signal?.addEventListener("abort", cancel, { once: true });
  try {
    steps.signal?.throwIfAborted();
    // Build the prompt and snapshot the pre-turn usage inside the failure
    // boundary. A failure here is a `prepare_turn` failure.
    await steps.promptBuild(controller.signal);
    await steps.preTurnUsage();
    steps.signal?.throwIfAborted();
    // The sequence owns the wall-clock timer. On a timeout it marks the run timed
    // out, aborts the shared signal, and cancels the started turn. The cancel
    // no-ops before `turnStart` returns, because `started` is still null.
    if (steps.deadlineControl || (steps.timeoutMs ?? 0) > 0) {
      deadline = createRunDeadlineController({
        ...steps.deadlineControl,
        timeoutSec: (steps.timeoutMs ?? 0) / 1000,
        leadSec: steps.deadlineControl?.policy?.leadSec,
        maxExtensions: steps.deadlineControl?.policy?.maxExtensions,
        approachingWarningEnabled: steps.deadlineControl?.policy?.enabled,
        onExpire: (snapshot) => {
          timedOut = true;
          const metadata = steps.deadlineControl && readRunDeadlineTimeoutMetadata(snapshot, true);
          controller.abort();
          void started?.cancel(metadata?.extensionOutcome ? formatRunDeadlineTimeout(metadata) : steps.timeoutMessage).catch(() => {});
          steps.deadlineControl?.onExpire?.(snapshot);
        },
      });
      detach = steps.deadlineControl?.attachController(deadline);
    }
    started = steps.turnStart(controller.signal, steps.deadlineControl ? undefined : steps.timeoutMs);
    if (steps.signal?.aborted) cancel();
    turnStarted = true;
    const terminal = await steps.eventRelay(started, () => deadline?.recordActivity());
    if (cancellation) await cancellation;
    return await steps.turnFinalize({ kind: "terminal", terminal, timedOut, ...settleDeadline() });
  } catch (error) {
    const phase: "prepare_turn" | "turn" = turnStarted ? "turn" : "prepare_turn";
    return await steps.turnFinalize({ kind: "error", error, phase, timedOut, ...settleDeadline() });
  } finally {
    settleDeadline();
    steps.signal?.removeEventListener("abort", cancel);
  }
}
