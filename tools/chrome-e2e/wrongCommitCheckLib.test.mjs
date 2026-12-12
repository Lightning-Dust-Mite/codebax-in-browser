import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildReport } from "./liveWrongCommitLib.mjs";
import { checkWrongCommitReport, isLiveReport } from "./wrongCommitCheckLib.mjs";

const base = { precondition: true, tokenFound: true, answers: 0, navigations: 0, replyShaMismatch: false };
const good = {
  S0: { ...base, answers: 1 },
  S1: { ...base, offerShown: true, swCalls: 3 },
  S2: { ...base, swCalls: 0 },
  S3: { ...base, swCalls: 0 },
  S4: { ...base, staleChip: true, swCalls: 3 },
  S5: { ...base, swCalls: 3, swIsCommitCalls: 0 },
};
const live = (observations) =>
  buildReport({
    observations,
    browser: "Chrome/x",
    rateLimitBefore: 60,
    rateLimitAfter: 40,
    callsUsed: 20,
    stoppedBecause: null,
    head: "h",
    build: {},
    startedAt: "t",
  });

test("a live report is detected by its observations and targets, a fixture report is not", () => {
  assert.equal(isLiveReport(live(good)), true);
  assert.equal(isLiveReport({ github: { steps: [] }, assertions: [] }), false);
  assert.equal(isLiveReport({ observations: {} }), false);
  assert.equal(isLiveReport(null), false);
});

test("a live report is judged by judgeLiveReport", () => {
  const ok = checkWrongCommitReport(live(good));
  assert.equal(ok.kind, "live");
  assert.equal(ok.ok, true);
  const bad = checkWrongCommitReport(live({ ...good, S2: { ...good.S2, answers: 1 } }));
  assert.equal(bad.kind, "live");
  assert.equal(bad.ok, false);
  assert.equal(checkWrongCommitReport(live({})).ok, false); // nothing observed is never a pass
});

test("a fixture-shaped report still goes to the fixture judge", () => {
  const r = checkWrongCommitReport({ github: { steps: [] }, assertions: [] });
  assert.equal(r.kind, "fixture");
  assert.equal(r.ok, false);
});

test("the CLI routes by shape and exits 0, 1 or 2", () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "wrongCommitCheck.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wcc-test-"));
  try {
    const write = (n, o) => {
      const f = path.join(dir, n);
      fs.writeFileSync(f, JSON.stringify(o));
      return f;
    };
    const run = (f) => spawnSync(process.execPath, [cli, f], { encoding: "utf8" });
    assert.equal(run(write("ok.json", live(good))).status, 0);
    assert.equal(run(write("bad.json", live({ ...good, S2: { ...good.S2, answers: 1 } }))).status, 1);
    assert.equal(run(write("fx.json", { github: { steps: [] }, assertions: [] })).status, 1);
    assert.equal(run(path.join(dir, "missing.json")).status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
