import { describe, expect, it, vi } from "vitest";
import { armStartupWatchdog, startupFailureReason } from "../src/startup-watchdog.js";

describe("armStartupWatchdog", () => {
  it("aborts when the probe has not started by the deadline", () => {
    vi.useFakeTimers();
    const abort = vi.fn();
    armStartupWatchdog(1000, () => false, abort);
    vi.advanceTimersByTime(1000);
    expect(abort).toHaveBeenCalledWith(startupFailureReason(1000));
    vi.useRealTimers();
  });
  it("does nothing when the probe started in time", () => {
    vi.useFakeTimers();
    const abort = vi.fn();
    armStartupWatchdog(1000, () => true, abort);
    vi.advanceTimersByTime(2000);
    expect(abort).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it("does nothing once disarmed", () => {
    vi.useFakeTimers();
    const abort = vi.fn();
    armStartupWatchdog(1000, () => false, abort)();
    vi.advanceTimersByTime(2000);
    expect(abort).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
