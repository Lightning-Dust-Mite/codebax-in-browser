import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { AC1_PARTS, CRITERIA, classifyKillCoverage, NO_PRODUCER, STATUS } from "./killEvidenceCoverage.mjs";

// In-memory records only: nothing here launches a process, a browser or a signal, and nothing is written or removed.
const PHASES = { "before-put": "PASS", "after-shard": "PASS", "before-commit": "PASS" };
const GOALS = {
  "browser-kill-at-put-phase": "see assertions (store level, real Chrome, SIGKILL of the started PID)",
  "service-worker-terminate":
    "NOT_RUN: needs the built extension and the heavy lane (product-path mode of the proposal)",
  "offscreen-close": "NOT_RUN: needs the built extension and the heavy lane (product-path mode of the proposal)",
  "cancel-ack-250ms": "NOT_RUN: acceptance 4 latency in a real browser",
  "kill-at-analyzer-boundaries": "NOT_RUN: downloading, extracting and analyzing are not reachable at store level",
  "quota-exceeded": "see storeQuotaRun.mjs (PR #487)",
};
const killPass = (o = {}) => ({
  outcome: "complete",
  verdict: "PASS",
  phaseVerdicts: { ...PHASES },
  goals: { ...GOALS },
  ...o,
});
const pass = (o = {}) => ({ verdict: "PASS", ...o });
const st = (r, k) => r.criteria[k].status;

test("REPRODUCTION: a complete PASS store-level kill run is NOT acceptance 1: service-worker, offscreen and analyzer kills stay NOT_RUN", () => {
  const r = classifyKillCoverage({ kill: killPass() });
  assert.equal(st(r, "put-phase-browser-kill"), STATUS.PASS);
  for (const k of NO_PRODUCER) assert.equal(st(r, k), STATUS.NOT_RUN, k);
  assert.equal(r.ac1, STATUS.NOT_VERIFIED);
  assert.notEqual(r.overall, STATUS.PASS);
});

test("nothing supplied: every criterion is NOT_RUN, never PASS", () => {
  for (const arg of [undefined, {}, null, [], "x", 7]) {
    const r = classifyKillCoverage(arg);
    for (const k of CRITERIA) assert.equal(st(r, k), STATUS.NOT_RUN, `${String(arg)} ${k}`);
    assert.equal(r.ac1, STATUS.NOT_RUN);
    assert.equal(r.overall, STATUS.NOT_RUN);
    assert.deepEqual(r.flags, []);
  }
});

test("the criteria with no producer can never be PASS, whatever the records say", () => {
  const everything = {
    kill: killPass({ goals: Object.fromEntries(Object.keys(GOALS).map((k) => [k, "PASS"])) }),
    cancel: pass(),
    growth: pass(),
    quota: pass({ outcome: "complete" }),
    session: { perturbations: ["service worker stopped before navigation 5"] },
  };
  const r = classifyKillCoverage(everything);
  for (const k of NO_PRODUCER) assert.equal(st(r, k), STATUS.NOT_RUN, k);
  assert.notEqual(r.ac1, STATUS.PASS);
  assert.notEqual(r.overall, STATUS.PASS);
  assert.equal(st(r, "cancel-ack-250ms"), STATUS.PASS);
  assert.equal(st(r, "release-30s-and-no-growth"), STATUS.PASS);
  assert.equal(st(r, "quota-exceeded-eviction"), STATUS.PASS);
});

test("a kill result that claims a no-producer goal is flagged and ignored", () => {
  const r = classifyKillCoverage({
    kill: killPass({ goals: { ...GOALS, "service-worker-terminate": "PASS", "offscreen-close": { ok: true } } }),
  });
  assert.equal(r.flags.length, 2);
  assert.match(r.flags[0], /service-worker-terminate .*no producer exists/);
  assert.equal(st(r, "service-worker-terminate"), STATUS.NOT_RUN);
  assert.equal(st(r, "offscreen-close"), STATUS.NOT_RUN);
  const clean = classifyKillCoverage({ kill: killPass() });
  assert.deepEqual(clean.flags, []);
});

test("a 'service worker stopped' perturbation is flagged and is not evidence", () => {
  const session = {
    perturbations: ["service worker stopped before navigation 12 (estimated 50 API calls since the last stop)"],
  };
  const r = classifyKillCoverage({ session });
  assert.equal(r.flags.length, 1);
  assert.match(r.flags[0], /not evidence of worker termination/);
  assert.equal(st(r, "service-worker-terminate"), STATUS.NOT_RUN);
  assert.deepEqual(classifyKillCoverage({ session: { perturbations: ["index refused; request repeated"] } }).flags, []);
  assert.deepEqual(classifyKillCoverage({ session: { perturbations: [1, null, {}] } }).flags, []);
});

test("put-phase kill: FAIL, partial, incomplete and inconsistent runs are never PASS", () => {
  const rows = [
    [{ verdict: "FAIL" }, STATUS.FAIL],
    [killPass({ verdict: "FAIL" }), STATUS.FAIL],
    [killPass({ verdict: "NOT_VERIFIED" }), STATUS.NOT_VERIFIED],
    [killPass({ verdict: "NOT_RUN" }), STATUS.NOT_VERIFIED],
    [killPass({ outcome: "incomplete" }), STATUS.NOT_VERIFIED],
    [killPass({ outcome: undefined }), STATUS.NOT_VERIFIED],
    [killPass({ phaseVerdicts: undefined }), STATUS.NOT_VERIFIED],
    [killPass({ phaseVerdicts: {} }), STATUS.NOT_VERIFIED],
    [killPass({ phaseVerdicts: { ...PHASES, "after-shard": "NOT_RUN" } }), STATUS.NOT_VERIFIED],
    [killPass({ phaseVerdicts: { ...PHASES, "after-shard": "ERROR" } }), STATUS.NOT_VERIFIED],
    [killPass({ verdict: "pass" }), STATUS.NOT_VERIFIED],
    [killPass({ verdict: ["PASS"] }), STATUS.NOT_VERIFIED],
    [killPass({ outcome: "Complete" }), STATUS.NOT_VERIFIED],
    ["PASS", STATUS.NOT_VERIFIED],
    [[], STATUS.NOT_VERIFIED],
    [0, STATUS.NOT_VERIFIED],
  ];
  for (const [kill, want] of rows)
    assert.equal(st(classifyKillCoverage({ kill }), "put-phase-browser-kill"), want, JSON.stringify(kill));
  assert.equal(st(classifyKillCoverage({ kill: killPass() }), "put-phase-browser-kill"), STATUS.PASS);
});

test("cancel ack maps the analyzer verdict one to one and nothing else is PASS", () => {
  for (const v of ["PASS", "FAIL", "NOT_VERIFIED"])
    assert.equal(st(classifyKillCoverage({ cancel: { verdict: v } }), "cancel-ack-250ms"), v);
  for (const bad of [{}, { verdict: "pass" }, { verdict: "NOT_RUN" }, { verdict: 1 }, { verdict: null }, [], "PASS"]) {
    assert.equal(
      st(classifyKillCoverage({ cancel: bad }), "cancel-ack-250ms"),
      STATUS.NOT_VERIFIED,
      JSON.stringify(bad),
    );
  }
});

test("release and no growth need BOTH a PASS cancel verdict and a PASS growth verdict", () => {
  const f = (cancel, growth) => st(classifyKillCoverage({ cancel, growth }), "release-30s-and-no-growth");
  assert.equal(f(pass(), pass()), STATUS.PASS);
  assert.equal(f(pass(), undefined), STATUS.NOT_VERIFIED);
  assert.equal(f(undefined, pass()), STATUS.NOT_VERIFIED);
  assert.equal(f(undefined, undefined), STATUS.NOT_RUN);
  assert.equal(f(pass(), { verdict: "FAIL" }), STATUS.FAIL);
  assert.equal(f({ verdict: "FAIL" }, pass()), STATUS.FAIL);
  assert.equal(f({ verdict: "FAIL" }, undefined), STATUS.FAIL);
  assert.equal(f(pass(), { verdict: "NOT_VERIFIED" }), STATUS.NOT_VERIFIED);
  assert.equal(f(pass(), { verdict: "bogus" }), STATUS.NOT_VERIFIED);
  assert.equal(f({ verdict: "NOT_VERIFIED" }, pass()), STATUS.NOT_VERIFIED);
});

test("quota is its own producer: complete PASS only", () => {
  const q = (quota) => st(classifyKillCoverage({ quota }), "quota-exceeded-eviction");
  assert.equal(q({ verdict: "PASS", outcome: "complete" }), STATUS.PASS);
  assert.equal(q({ verdict: "PASS" }), STATUS.NOT_VERIFIED);
  assert.equal(q({ verdict: "PASS", outcome: "incomplete" }), STATUS.NOT_VERIFIED);
  assert.equal(q({ verdict: "FAIL", outcome: "complete" }), STATUS.FAIL);
  assert.equal(q({ verdict: "NOT_VERIFIED", outcome: "complete" }), STATUS.NOT_VERIFIED);
  assert.equal(q("PASS"), STATUS.NOT_VERIFIED);
  assert.equal(q(undefined), STATUS.NOT_RUN);
  // the quota run is independent of the kill run: a kill FAIL does not change it and it does not change AC1
  const r = classifyKillCoverage({ kill: { verdict: "FAIL" }, quota: { verdict: "PASS", outcome: "complete" } });
  assert.equal(st(r, "quota-exceeded-eviction"), STATUS.PASS);
  assert.equal(r.ac1, STATUS.FAIL);
});

test("acceptance 1 aggregate: FAIL wins, PASS needs all four parts, else partial is NOT_VERIFIED", () => {
  assert.deepEqual([...AC1_PARTS], ["put-phase-browser-kill", ...NO_PRODUCER]);
  assert.equal(classifyKillCoverage({ kill: { verdict: "FAIL" } }).ac1, STATUS.FAIL);
  assert.equal(classifyKillCoverage({ kill: killPass({ outcome: "incomplete" }) }).ac1, STATUS.NOT_VERIFIED);
  assert.equal(classifyKillCoverage({ kill: killPass() }).ac1, STATUS.NOT_VERIFIED);
  assert.equal(classifyKillCoverage({ quota: pass({ outcome: "complete" }) }).ac1, STATUS.NOT_RUN);
  // overall: a measured failure anywhere is FAIL even when other criteria pass
  assert.equal(classifyKillCoverage({ kill: killPass(), cancel: { verdict: "FAIL" } }).overall, STATUS.FAIL);
});

test("hostile records never throw and never produce PASS", () => {
  const boom = () => {
    throw new Error("getter");
  };
  const hostile = [
    Object.create(null),
    new Proxy({}, { get: boom, has: boom, ownKeys: boom }),
    {
      get verdict() {
        return boom();
      },
    },
    {
      verdict: "PASS",
      get outcome() {
        return boom();
      },
      phaseVerdicts: PHASES,
    },
    {
      get goals() {
        return boom();
      },
      verdict: "PASS",
      outcome: "complete",
      phaseVerdicts: PHASES,
    },
    Symbol.iterator,
    () => 1,
  ];
  for (const x of hostile) {
    for (const slot of ["kill", "cancel", "growth", "quota", "session"]) {
      let r;
      assert.doesNotThrow(() => {
        r = classifyKillCoverage({ [slot]: x });
      }, slot);
      assert.notEqual(r.overall, STATUS.PASS);
      for (const k of NO_PRODUCER) assert.equal(st(r, k), STATUS.NOT_RUN);
    }
  }
});

// ---- tripwires against the real harness sources (read as text; nothing is imported, executed or spawned) ----
const here = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.join(here, "..", "chrome-e2e");
const sources = () =>
  readdirSync(e2e)
    .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
    .map((f) => [f, readFileSync(path.join(e2e, f), "utf8")]);

test("tripwire: the real kill-run goals still mark the producer-less kills NOT_RUN", () => {
  const lib = readFileSync(path.join(e2e, "recoveryKillLib.mjs"), "utf8");
  const block = lib.slice(lib.indexOf("export const GOALS"), lib.indexOf("};", lib.indexOf("export const GOALS")));
  assert.ok(block.length > 0, "GOALS block not found");
  for (const name of [...NO_PRODUCER, "cancel-ack-250ms"]) {
    const m = new RegExp(`"${name}":\\s*(?:\\n\\s*)?"([^"]*)"`).exec(block);
    assert.ok(m, `goal ${name} not found`);
    assert.ok(
      m[1].startsWith("NOT_RUN"),
      `${name} is no longer NOT_RUN in recoveryKillLib.mjs: extend killEvidenceCoverage.mjs with its producer record in the same change`,
    );
  }
});

test("tripwire: no harness yet kills the service worker or closes an offscreen target at a put-phase boundary", () => {
  const hooked = sources().filter(([, text]) => text.includes("onPutPhase"));
  assert.deepEqual(
    hooked.map(([f]) => f),
    ["recoveryKillRun.mjs"],
    "a new file uses the put-phase hook: extend killEvidenceCoverage.mjs",
  );
  for (const [f, text] of hooked) {
    assert.ok(
      !/ServiceWorker\.stopWorker|Target\.closeTarget|closeDocument/.test(text),
      `${f} now terminates a worker or target at a boundary: add its producer record to killEvidenceCoverage.mjs and replace this tripwire`,
    );
  }
});
