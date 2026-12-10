import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import {
  BUDGET_MS,
  DEFAULT_OFFSETS,
  judgeRun,
  latenciesOf,
  makeFiles,
  manyFilesTarball,
  offsetSchedule,
  parseOffsets,
  summarizeOffsets,
} from "./cancelLoad.mjs";

const SHA = "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00";
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

// ---- tarball generator ----------------------------------------------------------------------------------------------------------------
test("makeFiles: deterministic in (count, bytesPerFile, seed), distinct per seed, exact sizes, unique short .ts paths", () => {
  const a = makeFiles({ count: 250, bytesPerFile: 300, seed: 7 });
  assert.deepEqual(a, makeFiles({ count: 250, bytesPerFile: 300, seed: 7 }));
  assert.notDeepEqual(a, makeFiles({ count: 250, bytesPerFile: 300, seed: 8 }));
  const names = Object.keys(a);
  assert.equal(names.length, 250);
  assert.ok(names.every((n) => /^src\/d\d\d\/f\d{5}\.ts$/.test(n)));
  assert.ok(
    Object.values(a).every((t) => Buffer.byteLength(t) === 300 && t.endsWith("\n") && !t.slice(0, -1).includes("\n")),
  );
  assert.ok(new Set(Object.values(a)).size === 250, "files differ from one another");
  assert.equal(new Set(names.map((n) => n.slice(4, 7))).size, 100, "spread over 100 directories");
});

test("makeFiles refuses a non-positive count and a tiny file size", () => {
  assert.throws(() => makeFiles({ count: 0, bytesPerFile: 100 }), /count/);
  assert.throws(() => makeFiles({ count: 1, bytesPerFile: 8 }), /bytesPerFile/);
});

test("manyFilesTarball: byte-identical for the same inputs and every file readable back under the wrapper directory", () => {
  const args = { root: `cancel-${SHA}`, count: 40, bytesPerFile: 200, seed: 3 };
  const gz = manyFilesTarball(args);
  assert.equal(sha256(gz), sha256(manyFilesTarball(args)));
  const tar = gunzipSync(gz);
  const files = makeFiles(args);
  let at = 512; // past the wrapper directory header
  let n = 0;
  while (tar[at] !== 0) {
    const name = tar
      .subarray(at, at + 100)
      .toString("utf8")
      .replace(/\0.*$/s, "");
    const size = Number.parseInt(tar.subarray(at + 124, at + 135).toString("ascii"), 8);
    assert.equal(tar.subarray(at + 512, at + 512 + size).toString("utf8"), files[name.slice(`cancel-${SHA}/`.length)]);
    at += 512 + Math.ceil(size / 512) * 512;
    n++;
  }
  assert.equal(n, 40);
  assert.ok(gz.length < tar.length, "the archive compresses, but nowhere near the 200x inflate-ratio cap");
  assert.ok(tar.length / gz.length < 50);
});

// ---- offset schedule --------------------------------------------------------------------------------------------------------------------
test("parseOffsets: a comma list of non-negative integers, the fallback when absent, a refusal for anything else", () => {
  assert.deepEqual(parseOffsets("100, 250,0", [1]), [100, 250, 0]);
  assert.deepEqual(parseOffsets(undefined, [5, 6]), [5, 6]);
  assert.deepEqual(parseOffsets("", [5, 6]), [5, 6]);
  for (const bad of ["1,,2", "-5", "1.5", "abc", "10,x"])
    assert.throws(() => parseOffsets(bad, [1]), /bad cancel offsets/);
  const fb = [1, 2];
  parseOffsets(undefined, fb).push(9);
  assert.deepEqual(fb, [1, 2], "the fallback is copied, never handed out");
});

test("offsetSchedule: download before extract, offsets ascending, reps innermost, every combination exactly once", () => {
  const s = offsetSchedule({ offsets: { download: [1000, 250, 100], extract: [2000] }, reps: 2 });
  assert.deepEqual(s, [
    { phase: "download", afterMs: 100, rep: 0 },
    { phase: "download", afterMs: 100, rep: 1 },
    { phase: "download", afterMs: 250, rep: 0 },
    { phase: "download", afterMs: 250, rep: 1 },
    { phase: "download", afterMs: 1000, rep: 0 },
    { phase: "download", afterMs: 1000, rep: 1 },
    { phase: "extract", afterMs: 2000, rep: 0 },
    { phase: "extract", afterMs: 2000, rep: 1 },
  ]);
  const d = DEFAULT_OFFSETS;
  assert.equal(offsetSchedule({ offsets: d, reps: 3 }).length, 3 * (d.download.length + d.extract.length));
});

test("offsetSchedule refuses zero reps and tolerates a phase with no offsets", () => {
  assert.throws(() => offsetSchedule({ offsets: DEFAULT_OFFSETS, reps: 0 }), /reps/);
  assert.deepEqual(offsetSchedule({ offsets: { download: [10] }, reps: 1 }), [
    { phase: "download", afterMs: 10, rep: 0 },
  ]);
});

// ---- latencies and summaries ------------------------------------------------------------------------------------------------------------
test("latenciesOf: the three differences from the stamps, rounded to 0.01, null where a stamp is missing", () => {
  assert.deepEqual(latenciesOf({ dueAt: 1000, firedAt: 1012.345, rxAt: 1020, ackAt: 1031.5 }), {
    fireLateMs: 12.35,
    cancelCallMs: 11.5,
    dueToAckMs: 31.5,
  });
  assert.deepEqual(latenciesOf({ dueAt: 1000, firedAt: 1005 }), {
    fireLateMs: 5,
    cancelCallMs: null,
    dueToAckMs: null,
  });
  assert.deepEqual(latenciesOf({ dueAt: Number.NaN, firedAt: 1, rxAt: 2, ackAt: 3 }), {
    fireLateMs: null,
    cancelCallMs: 1,
    dueToAckMs: null,
  });
});

const good = {
  cancelDelivered: true,
  dueToAckMs: 40,
  endedPhase: "cancelled",
  slotFree: true,
  offscreenCreated: false,
};

test("judgeRun: measured needs a delivered cancel to a running job and a non-negative ack time; the invariants are separate", () => {
  assert.deepEqual(judgeRun(good), {
    measured: true,
    endedCancelled: true,
    slotFree: true,
    offscreenNeverCreated: true,
  });
  assert.equal(judgeRun({ ...good, cancelDelivered: false }).measured, false);
  assert.equal(judgeRun({ ...good, finishedBeforeCancel: true }).measured, false);
  assert.equal(judgeRun({ ...good, dueToAckMs: null }).measured, false);
  assert.equal(judgeRun({ ...good, dueToAckMs: -1 }).measured, false);
  assert.equal(judgeRun({ ...good, dueToAckMs: 0 }).measured, true);
  for (const phase of ["failed", "complete", "partial", "downloading", undefined])
    assert.equal(judgeRun({ ...good, endedPhase: phase }).endedCancelled, false);
  assert.equal(judgeRun({ ...good, slotFree: undefined }).slotFree, false);
  assert.equal(judgeRun({ ...good, offscreenCreated: true }).offscreenNeverCreated, false);
  assert.equal(judgeRun({ ...good, offscreenCreated: undefined }).offscreenNeverCreated, false, "unknown is not never");
});

test("summarizeOffsets: max and P95 per (phase, offset) over measured runs only, plus the over-budget count", () => {
  const run = (phase, afterMs, dueToAckMs, extra = {}) => ({
    ...good,
    phase,
    afterMs,
    dueToAckMs,
    fireLateMs: 1,
    cancelCallMs: dueToAckMs - 1,
    phaseAtFire: phase === "download" ? "downloading" : "extracting",
    ...extra,
  });
  const out = summarizeOffsets([
    run("download", 100, 30),
    run("download", 100, 300),
    run("download", 100, 9999, { finishedBeforeCancel: true }),
    run("extract", 500, 80, { phaseAtFire: "downloading" }),
    run("download", 250, 250),
    run("download", 250, 250.01),
  ]);
  assert.equal(out.length, 3);
  assert.deepEqual(
    [out[2].afterMs, out[2].scheduled, out[2].overBudget],
    [250, 2, 1],
    "exactly 250 ms is within the budget",
  );
  const [d, e] = [out[0], out[1]];
  assert.deepEqual(
    [d.phase, d.afterMs, d.scheduled, d.measured, d.inPhase, d.overBudget],
    ["download", 100, 3, 2, 2, 1],
  );
  assert.equal(d.dueToAckMs.max, 300);
  assert.equal(d.dueToAckMs.p95, 300);
  assert.equal(d.dueToAckMs.n, 2);
  assert.deepEqual([e.phase, e.measured, e.inPhase, e.overBudget], ["extract", 1, 0, 0]);
  assert.equal(BUDGET_MS, 250);
  assert.equal(summarizeOffsets([]).length, 0);
});

test("summarizeOffsets: an offset whose runs were all unusable still appears, with measured 0 and no latency summary", () => {
  const [o] = summarizeOffsets([{ ...good, phase: "extract", afterMs: 4000, cancelDelivered: false }]);
  assert.deepEqual([o.scheduled, o.measured, o.dueToAckMs], [1, 0, { n: 0 }]);
});
