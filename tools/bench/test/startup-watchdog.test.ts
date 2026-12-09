import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStartupGate, STARTUP_TIMEOUT_MS, startupFailureReason } from "../src/startup-watchdog.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createStartupGate", () => {
  it("aborts exactly at STARTUP_TIMEOUT_MS when installed never arrives", () => {
    const abort = vi.fn();
    createStartupGate(abort);
    vi.advanceTimersByTime(STARTUP_TIMEOUT_MS - 1);
    expect(abort).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(abort).toHaveBeenCalledWith(startupFailureReason(STARTUP_TIMEOUT_MS));
  });
  it("keeps a generous deadline (cold Chrome start plus extension install)", () => {
    expect(STARTUP_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
    expect(STARTUP_TIMEOUT_MS).toBeLessThanOrEqual(120_000);
  });
  it("does not abort once installed arrived", () => {
    const abort = vi.fn();
    createStartupGate(abort).onInstalled();
    vi.advanceTimersByTime(STARTUP_TIMEOUT_MS * 2);
    expect(abort).not.toHaveBeenCalled();
  });
  it("does not abort once disarmed", () => {
    const abort = vi.fn();
    createStartupGate(abort).disarm();
    vi.advanceTimersByTime(STARTUP_TIMEOUT_MS * 2);
    expect(abort).not.toHaveBeenCalled();
  });
});

describe("run-v2 wiring", () => {
  const src = fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "run-v2.ts"),
    "utf8",
  );
  it("creates the gate with the shared abort, notifies it from the installed handler and disarms it on dispose", () => {
    expect(src).toMatch(/startupGate = createStartupGate\(abort\)/);
    expect(src).toMatch(/installed: \(\) => \{\s*startupGate\?\.onInstalled\(\);/);
    expect(src).toMatch(/disposer\.add\("disarm startup watchdog", \(\) => startupGate\?\.disarm\(\)\)/);
  });
});
