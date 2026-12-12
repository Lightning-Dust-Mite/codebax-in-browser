import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLaunchOptions, CDP_EMULATION, describeRun, parsePort } from "./run-options.mjs";

test("parsePort defaults to ephemeral and accepts only 9500-9599", () => {
  assert.equal(parsePort(undefined), 0);
  assert.equal(parsePort("9500"), 9500);
  assert.equal(parsePort("9599"), 9599);
  for (const bad of ["9499", "9600", "9333", "3333", "abc", "95.5", "-9500", ""]) assert.throws(() => parsePort(bad), /--port/);
});

test("buildLaunchOptions keeps the default and gates executable path to a single chromium run", () => {
  assert.deepEqual(buildLaunchOptions({ engines: ["chromium", "webkit"] }), { headless: true });
  assert.deepEqual(buildLaunchOptions({ executablePath: "/x/chrome", engines: ["chromium"] }), { headless: true, executablePath: "/x/chrome" });
  assert.throws(() => buildLaunchOptions({ executablePath: "/x/chrome", engines: ["chromium", "firefox"] }), /chromium/);
  assert.throws(() => buildLaunchOptions({ executablePath: "/x/ff", engines: ["firefox"] }), /chromium/);
});

test("describeRun labels the binary by basename and marks emulation", () => {
  assert.deepEqual(describeRun({}), {});
  assert.equal(describeRun({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" }).executable, "system:Google Chrome");
  const e = describeRun({ cdpEmulation: true }).emulation;
  assert.equal(e.kind, "cdp");
  assert.equal(e.cpuThrottlingRate, CDP_EMULATION.cpuThrottlingRate);
  assert.match(e.note, /emulation, not a device/);
});
