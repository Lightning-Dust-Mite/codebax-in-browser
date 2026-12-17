// Unit tests of the pure helpers of the CIB-42 kill-recovery run. Run with: node --test tools/chrome-e2e/recoveryKill.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  accountingProblems,
  expectedAfterKill,
  GOALS,
  isForbiddenPort,
  PUT_PHASES,
  parseArgs,
  recoveryProblems,
  summarize,
  visibilityProblems,
} from "./recoveryKillLib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("PUT_PHASES equals the store's list, in order", () => {
  const src = readFileSync(path.join(here, "..", "..", "apps", "extension", "src", "store", "shardStore.ts"), "utf8");
  const body = /export const PUT_PHASES = \[([^\]]*)\]/.exec(src)?.[1] ?? "";
  assert.deepEqual(
    [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]),
    PUT_PHASES,
  );
});

test("parseArgs requires --out, accepts known phases only and keeps store order", () => {
  assert.deepEqual(parseArgs(["--out", "r.json"]), { out: "r.json", phases: PUT_PHASES });
  assert.deepEqual(parseArgs(["--out", "r.json", "--phase", "published", "--phase", "planned"]).phases, [
    "planned",
    "published",
  ]);
  assert.throws(() => parseArgs([]), /usage/);
  assert.throws(() => parseArgs(["--out", "r.json", "--phase", "nope"]), /unknown/);
  assert.throws(() => parseArgs(["--out"]), /incomplete/);
});

test("the campaign's ports stay forbidden", () => {
  for (const p of [9333, 9339, 9340, 3333, 9350]) assert.equal(isForbiddenPort(p), true);
});

test("only a kill after publication leaves the key visible", () => {
  for (const p of PUT_PHASES) assert.equal(expectedAfterKill(p), p === "published" ? "complete" : "absent");
  assert.throws(() => expectedAfterKill("nope"), /unknown/);
});

test("recoveryProblems tolerates writing residue, flags torn publications and orphans", () => {
  const ok = recoveryProblems({
    manifests: [
      { id: "a", state: "complete", shardCount: 2 },
      { id: "w", state: "writing", shardCount: 2 },
    ],
    shardCounts: { a: 2, w: 1 },
  });
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.residue.length, 1);
  const strict = recoveryProblems(
    { manifests: [{ id: "w", state: "writing", shardCount: 2 }], shardCounts: { w: 2 } },
    { allowWriting: false },
  );
  assert.match(strict.problems[0], /writing record left/);
  const bad = recoveryProblems({
    manifests: [{ id: "a", state: "complete", shardCount: 3 }],
    shardCounts: { a: 2, z: 1 },
  });
  assert.equal(bad.problems.length, 2);
  assert.match(bad.problems.join(";"), /2 shards stored, manifest says 3/);
  assert.match(bad.problems.join(";"), /orphan shards.*z/);
});

test("visibilityProblems judges each side of the publication point", () => {
  const whole = [
    { ok: true, match: true },
    { ok: true, match: true },
  ];
  assert.deepEqual(visibilityProblems("published", { listed: true, shards: whole }), []);
  assert.equal(visibilityProblems("published", { listed: false, shards: whole }).length, 1);
  assert.match(
    visibilityProblems("published", { listed: true, shards: [whole[0], { ok: true, match: false }] })[0],
    /1 of 2/,
  );
  const none = [{ ok: false }, { ok: false }];
  assert.deepEqual(visibilityProblems("tx2-publishing", { listed: false, shards: none }), []);
  assert.equal(visibilityProblems("tx1-committed", { listed: true, shards: whole }).length, 2);
});

test("accountingProblems compares the byte total, manifests and shards with a clean run", () => {
  const raw = {
    manifests: [
      { id: "a", state: "complete", bytes: 10 },
      { id: "b", state: "complete", bytes: 20 },
    ],
    shardCounts: { a: 1, b: 2 },
  };
  const expected = { bytes: 30, snapshots: 2, shards: 3 };
  assert.deepEqual(accountingProblems({ totalBytes: 30, raw, expected }), []);
  assert.equal(accountingProblems({ totalBytes: 40, raw, expected }).length, 2);
  assert.match(
    accountingProblems({ totalBytes: 30, raw: { ...raw, shardCounts: { a: 1, b: 2, z: 4 } }, expected })[0],
    /7 shards/,
  );
});

test("summarize: a case that never reached its boundary is never PASS", () => {
  const pass = { status: "PASS" };
  const done = [{ status: "RAN" }];
  assert.deepEqual(
    { ...summarize({ assertions: [pass], cases: done }) },
    { outcome: "complete", verdict: "PASS", passed: 1, failed: 0, casesNotRun: 0, casesErrored: 0 },
  );
  const notRun = summarize({ assertions: [pass], cases: [...done, { status: "NOT_RUN" }] });
  assert.equal(notRun.outcome, "incomplete");
  assert.equal(notRun.verdict, "NOT_RUN");
  assert.equal(summarize({ assertions: [{ status: "FAIL" }], cases: done }).verdict, "FAIL");
  assert.equal(summarize({ assertions: [], cases: [{ status: "ERROR" }] }).verdict, "FAIL");
});

test("goals this harness does not prove are never reported as proven", () => {
  for (const id of ["service-worker-terminate", "offscreen-close", "cancel-ack-250ms", "kill-at-analyzer-boundaries"])
    assert.match(GOALS[id], /^NOT_RUN/);
});

test("the runner kills the exact started PID and relaunches on the same profile", () => {
  const src = readFileSync(path.join(here, "recoveryKillRun.mjs"), "utf8");
  assert.match(src, /first\.chrome\.kill\("SIGKILL"\)/);
  assert.equal(src.match(/= await launch\(profile\)/g)?.length, 2);
  assert.doesNotMatch(src, /pkill|killall|process\.kill/);
});
