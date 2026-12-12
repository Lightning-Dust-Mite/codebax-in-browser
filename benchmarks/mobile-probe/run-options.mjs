// Pure option helpers for run.mjs: system-browser override and optional Chromium CDP emulation.
// Emulation is labelled as emulation in the result file; it is never real-device evidence.
import { basename } from "node:path";

export const PORT_MIN = 9500;
export const PORT_MAX = 9599;

export const CDP_EMULATION = Object.freeze({
  cpuThrottlingRate: 4,
  network: Object.freeze({ offline: false, latency: 150, downloadThroughput: 204800, uploadThroughput: 93750 }),
  deviceMetrics: Object.freeze({ width: 390, height: 844, deviceScaleFactor: 3, mobile: true }),
  touch: true,
});

/** Returns a validated TCP port in 9500-9599, or 0 (ephemeral) when unset. Throws on anything else. */
export function parsePort(raw) {
  if (raw === undefined) return 0;
  if (!/^\d+$/.test(String(raw))) throw new Error(`--port must be an integer in ${PORT_MIN}-${PORT_MAX}`);
  const n = Number(raw);
  if (n < PORT_MIN || n > PORT_MAX) throw new Error(`--port must be in ${PORT_MIN}-${PORT_MAX}`);
  return n;
}

/** Playwright launch options. An explicit executable path is only valid for a single chromium run. */
export function buildLaunchOptions({ executablePath, engines }) {
  if (executablePath === undefined) return { headless: true };
  if (engines.length !== 1 || engines[0] !== "chromium") throw new Error("--executable-path requires --engines chromium");
  return { headless: true, executablePath };
}

/** Result-file fields that state what was emulated and which browser binary was used. */
export function describeRun({ executablePath, cdpEmulation }) {
  const extra = {};
  if (executablePath !== undefined) extra.executable = `system:${basename(executablePath)}`;
  if (cdpEmulation) extra.emulation = { kind: "cdp", note: "CDP CPU/network throttling and mobile device metrics; emulation, not a device", ...CDP_EMULATION };
  return extra;
}
