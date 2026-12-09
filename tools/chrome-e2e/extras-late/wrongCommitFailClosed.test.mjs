import assert from "node:assert/strict";
import test from "node:test";
import { branchPage, judgeControlGate, judgeWrongCommitCase, run } from "./wrongCommitFailClosed.mjs";

const refused = { rows: 0, navigations: 0, tokenFound: true, staleChip: true };

test("a refused case: no rows, no navigation, token clicked, stale chip where required", () => {
  for (const k of ["moved-tip", "forged-hint", "redirected-tip-read"])
    assert.equal(judgeWrongCommitCase(k, refused).ok, true, k);
});

test("each observation is load-bearing (mutation table): flipping any one fails the case", () => {
  const flips = [
    ["rows", { rows: 1 }, /usages row/],
    ["navigation", { navigations: 1 }, /navigated/],
    ["token", { tokenFound: false }, /token/],
    ["missing rows observation", { rows: undefined }, /usages row/],
    ["missing navigations observation", { navigations: undefined }, /navigated/],
  ];
  for (const k of ["moved-tip", "forged-hint", "redirected-tip-read"])
    for (const [name, patch, re] of flips) {
      const v = judgeWrongCommitCase(k, { ...refused, ...patch });
      assert.equal(v.ok, false, `${k}: ${name}`);
      assert.match(v.problems.join(";"), re, `${k}: ${name}`);
    }
});

test("the stale chip is required for the moved tip and the forged hint, not for a refused redirect", () => {
  assert.equal(judgeWrongCommitCase("moved-tip", { ...refused, staleChip: false }).ok, false);
  assert.equal(judgeWrongCommitCase("forged-hint", { ...refused, staleChip: undefined }).ok, false);
  assert.equal(judgeWrongCommitCase("redirected-tip-read", { ...refused, staleChip: false }).ok, true);
});

test("control needs usages rows; a failed control gates every case (NOT_VERIFIED, never PASS)", () => {
  const ok = judgeWrongCommitCase("control", { rows: 2 });
  assert.equal(ok.ok, true);
  assert.equal(judgeControlGate(ok).run, true);
  for (const rows of [0, undefined, Number.NaN]) {
    const bad = judgeWrongCommitCase("control", { rows });
    assert.equal(bad.ok, false);
    assert.equal(judgeControlGate(bad).run, false);
  }
});

test("branchPage names the ref `main` in the embedded data and the URL", () => {
  const sha = "1234567890abcdef1234567890abcdef12345678";
  const p = branchPage({ owner: "o", repo: "r", sha, path: "src/a.ts", source: "x\n" });
  assert.equal(p.url, "https://github.com/o/r/blob/main/src/a.ts");
  assert.match(p.html, /"name":"main"/);
  assert.match(p.html, new RegExp(`"currentOid":"${sha}"`));
});

test("run removes its API override and extra page even when a case throws", async () => {
  const extraPages = new Map([["https://github.com/keep", { url: "https://github.com/keep" }]]);
  const apiOverride = { fn: null };
  const boom = () => Promise.reject(new Error("boom"));
  const env = {
    cdp: { send: boom },
    evalPage: boom,
    waitFor: boom,
    sleep: () => Promise.resolve(),
    handled: [],
    extraPages,
    apiOverride,
    identity: { owner: "o", repo: "r", repoId: 1, sha: "1234567890abcdef1234567890abcdef12345678" },
    line: 4,
    fixtureFile: "src/main.ts",
  };
  await assert.rejects(run(env), /boom/);
  assert.equal(apiOverride.fn, null);
  assert.deepEqual([...extraPages.keys()], ["https://github.com/keep"]);
});
