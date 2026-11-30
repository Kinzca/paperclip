import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRunDeadlineController } from "./deadline-controller.js";

describe("run deadline controller", () => {
  beforeEach(() => vi.useFakeTimers().setSystemTime(1000));
  afterEach(() => vi.useRealTimers());

  it("arms no timers for an unlimited run", () => {
    const onApproachingTimeout = vi.fn();
    const onExpire = vi.fn();
    const controller = createRunDeadlineController({ timeoutSec: 0, onApproachingTimeout, onExpire });
    vi.advanceTimersByTime(86_400_000);
    expect(controller.snapshot()).toMatchObject({ unlimited: true, timeoutConfigured: false, deadlineAtMs: null });
    expect(vi.getTimerCount()).toBe(0);
    expect(onApproachingTimeout).not.toHaveBeenCalled();
    expect(onExpire).not.toHaveBeenCalled();
  });

  it("warns once per deadline and reapplies the lead time after extension", () => {
    const onApproachingTimeout = vi.fn();
    const onExpire = vi.fn();
    const controller = createRunDeadlineController({ timeoutSec: 30, leadSec: 5, onApproachingTimeout, onExpire });
    vi.advanceTimersByTime(24_999);
    expect(onApproachingTimeout).not.toHaveBeenCalled();
    controller.recordActivity();
    vi.advanceTimersByTime(1);
    expect(onApproachingTimeout).toHaveBeenCalledOnce();
    expect(onApproachingTimeout).toHaveBeenLastCalledWith(expect.objectContaining({ lastActivityAtMs: 25999, activityCount: 1 }));
    expect(controller.extendDeadline(12)).toMatchObject({ deadlineAtMs: 43_000, effectiveTimeoutSec: 42, extensionsGranted: 1 });
    vi.advanceTimersByTime(11_999);
    expect(onApproachingTimeout).toHaveBeenCalledOnce();
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onApproachingTimeout).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5_000);
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it("cancels expiry and warnings when made unlimited", () => {
    const onExpire = vi.fn();
    const onApproachingTimeout = vi.fn();
    const controller = createRunDeadlineController({ timeoutSec: 30, leadSec: 5, onApproachingTimeout, onExpire });
    expect(controller.makeUnlimited()).toMatchObject({
      unlimited: true, effectiveTimeoutSec: 0, deadlineAtMs: null, lastExtensionOutcome: "unlimited",
    });
    vi.advanceTimersByTime(60_000);
    expect(onExpire).not.toHaveBeenCalled();
    expect(onApproachingTimeout).not.toHaveBeenCalled();
  });

  it.each(["timeout_extension_denied", "timeout_extension_expired"] as const)("expires after the wrap-up for %s", (reason) => {
    const onExpire = vi.fn();
    const onSoftWrapUp = vi.fn();
    const controller = createRunDeadlineController({ timeoutSec: 30, onExpire, onSoftWrapUp });
    controller.denyAndGraceTerminate(2, reason);
    expect(onSoftWrapUp).toHaveBeenCalledWith({ graceSec: 2, reason });
    vi.advanceTimersByTime(1999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ lastExtensionOutcome: reason, expired: true }));
  });

  it.each(["extend", "unlimited"])("can %s during the pending-request grace period", (action) => {
    const onExpire = vi.fn();
    const controller = createRunDeadlineController({
      timeoutSec: 1,
      onBeforeExpire: () => controller.denyAndGraceTerminate(2, "timeout_extension_expired"),
      onExpire,
    });
    vi.advanceTimersByTime(1500);
    expect(controller.snapshot().lastExtensionOutcome).toBe("timeout_extension_expired");
    if (action === "extend") controller.extendDeadline(10);
    else controller.makeUnlimited();
    vi.advanceTimersByTime(3000);
    expect(onExpire).not.toHaveBeenCalled();
    expect(controller.snapshot().lastExtensionOutcome).toBe(action === "extend" ? "extended" : "unlimited");
    controller.dispose();
    controller.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([[20, 15_000], [0.8, 600]])("clamps the warning for a %ss timeout", (timeoutSec, warningAtMs) => {
    const onApproachingTimeout = vi.fn();
    createRunDeadlineController({ timeoutSec, onApproachingTimeout, onExpire: vi.fn() });
    vi.advanceTimersByTime(warningAtMs - 1);
    expect(onApproachingTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onApproachingTimeout).toHaveBeenCalledOnce();
  });

  it("keeps expiry armed after reaching the warning quota", () => {
    const onApproachingTimeout = vi.fn();
    const onExpire = vi.fn();
    const controller = createRunDeadlineController({ timeoutSec: 30, leadSec: 5, maxExtensions: 1, onApproachingTimeout, onExpire });
    expect(() => controller.extendDeadline(0)).toThrow(RangeError);
    expect(() => controller.extendDeadline(Infinity)).toThrow(RangeError);
    controller.extendDeadline(10);
    vi.advanceTimersByTime(40_000);
    expect(onApproachingTimeout).not.toHaveBeenCalled();
    expect(onExpire).toHaveBeenCalledOnce();
  });
});
