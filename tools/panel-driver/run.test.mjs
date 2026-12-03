// Startup guard for run.mjs (no browser, no network): the entry script must load, resolve every lib.mjs import, and fail only with its own
// configuration errors. A missing import surfaces here as a ReferenceError instead of at the first live run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const RUN = path.join(import.meta.dirname, "run.mjs");

function runWith(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "panel-run-test-"));
  const labels = path.join(dir, "labels.json");
  fs.writeFileSync(labels, JSON.stringify({ language: "Python", symbols: [] }));
  const r = spawnSync(process.execPath, [RUN], {
    env: {
      PATH: process.env.PATH,
      CHROME_BIN: "/nonexistent/chrome",
      LABELS: labels,
      OUT_DIR: path.join(dir, "out"),
      ...env,
    },
    encoding: "utf8",
    timeout: 20_000,
  });
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}

test("run.mjs loads and rejects a delay below the floor with its own error", () => {
  const r = runWith({ DELAY_MS: "100" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /DELAY_MS must be an integer >= 3000/);
  assert.doesNotMatch(r.stderr, /ReferenceError|SyntaxError|does not provide an export/);
});

test("run.mjs reports a missing required variable by name", () => {
  const r = runWith({ CHROME_BIN: "" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /CHROME_BIN is required/);
});
