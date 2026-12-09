// Golden Python ENGINE lane (CIB-103). EXPERIMENTAL Python: nothing here is an accuracy claim or a support claim.
//
// What this lane is: a judge over the output of the existing real-Chrome Python phase (run.mjs with PY_VERIFY=1, pyPhase.mjs), i.e. the
// real offscreen document, the real pyWorker.js and the lock-pinned Pyright overlay engine in a real Chrome for Testing, driven through the
// service worker's analysis step (swHarness.ts). What it is NOT: a user journey. No content script, no card, no click, no Open happens in
// that phase, so none of the journey steps of docs/engineering/GOLDEN-JOURNEYS.md (INDEX-001..004, IDLE, NEXT, RESULT, OPEN) is covered
// for Python here. The Python journey on the fixture is judged by cli.mjs --layer g1 --lang python (GJ-PY-INDEX-001 to GJ-PY-OPEN-001, CIB-103);
// GJ-PY-JOURNEY-001 (live github.com) stays a declared NOT_RUN gap.
//
//   node tools/chrome-e2e/golden/pyEngine.mjs --reuse DIR [--out DIR] [--negative-control NAME]
//   node tools/chrome-e2e/golden/pyEngine.mjs --run --ext-dir DIR --sw-bundle FILE --chrome BIN [--build-log FILE] [--out DIR]
//
// --reuse DIR judges an earlier harness output directory (report.json, python-evidence.json, engine-build.log), evidenceSource "replayed".
// --run starts run.mjs with PY_VERIFY=1 against DIR (an extension built with CODEBAX_PY_ENGINE_DIR) and judges its fresh output. Chrome gets
// a throw-away profile and an ephemeral DevTools port (run.mjs: mkdtemp profile, --remote-debugging-port=0, fixture server on port 0).
// Exit codes as cli.mjs: 0 PASS, 1 FAIL, 2 BLOCKED (no harness report: the browser run crashed or never started), 3 NOT_RUN (the Python
// phase did not run, or a required observation is missing; never PASS). With --negative-control the exit code is 0 only when the SPECIFIC
// scenario the control breaks FAILS.
//
// Every expected value below is LITERAL and written by hand from the fixture text (tools/chrome-e2e/pyFixture.mjs, columns are 0-based
// UTF-16) and ADR-0004 (a constructor call resolves to the class; an import alias resolves through to the declaration). Nothing is imported
// from the code under test or from the harness's own expectation module, and the judge never reads the harness's `ok` or `expected`
// fields: only what was observed (`actual`, replies, counts, timings).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIdentity, counts, EXIT, osInfo, overall } from "./report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..");

/** The fixture snapshot the phase analyses (fixture-owner/fixture-py-repo at abcdef01...), its Python files, and the one non-Python file. */
export const PY_SHARD_PATHS = Object.freeze(["app.py", "pkg/__init__.py", "pkg/core.py"]);
export const PY_NON_PYTHON = Object.freeze(["notes.txt"]);
export const PY_ANALYZER_ID = "pyright-codebax";
export const PY_ANALYZER_VERSION_PREFIX = "1.1.415+";

/** Declaration positions (file:line:col): class Widget, method run, function helper (pkg/core.py). __init__ (line 2) is never a target. */
const WIDGET = "pkg/core.py:1:6";
const RUN = "pkg/core.py:5:8";
const HELPER = "pkg/core.py:9:4";

/** Use site "file:line:col token" -> the declaration it must resolve to. 12 sites, the same 12 the harness probes, written out here. */
export const PY_DEFINITIONS = Object.freeze({
  "app.py:2:16 Widget": WIDGET, // from pkg import Widget, helper  (through the __init__ re-export)
  "app.py:2:24 helper": HELPER,
  "app.py:3:21 Widget": WIDGET, // from pkg.core import Widget as W2
  "app.py:3:31 W2": WIDGET, // the alias resolves through to the class
  "app.py:5:4 Widget": WIDGET, // w = Widget(): constructor call -> the class, not __init__
  "app.py:6:6 run": RUN, // x = w.run()
  "app.py:7:4 helper": HELPER,
  "app.py:8:4 W2": WIDGET, // z = W2(): renamed import, constructor call
  "pkg/__init__.py:2:18 Widget": WIDGET, // from .core import Widget, helper
  "pkg/__init__.py:2:26 helper": HELPER,
  "pkg/core.py:9:16 Widget": WIDGET, // def helper() -> Widget: (return annotation)
  "pkg/core.py:10:11 Widget": WIDGET, // return Widget()
});

/** Every reference to class Widget, as an exact set (the declaration's own identifier is excluded from this set). */
export const PY_WIDGET_REFERENCES = Object.freeze([
  "app.py:2:16",
  "app.py:3:21",
  "app.py:3:31",
  "app.py:5:4",
  "app.py:8:4",
  "pkg/__init__.py:2:18",
  "pkg/core.py:9:16",
  "pkg/core.py:10:11",
]);

/** `import os` (app.py line 1, column 7): a stdlib module is an external target, never a navigable path. */
export const PY_EXTERNAL = Object.freeze({ at: "app.py:1:7 os", actual: "external" });

export const CANCEL_ACK_BUDGET_MS = 250; // the cancel acknowledgement budget (ADR-0010); unchanged
export const WORKER_RELEASE_BUDGET_MS = 30_000; // the worker termination budget after a cancel; unchanged

/** The build log lines the CI engine build prints (copyPyEngine / pyFlag); a fresh local run tees its own build into engine-build.log. */
export const BUILD_LOG_INCLUDED = "py engine: INCLUDED (sha256, size and finding multiset equal py-engine.lock.json)";
export const BUILD_LOG_ROUTING_ON = "py flag: routing ON";

const assertionsOf = (report) => new Map((report?.assertions ?? []).map((a) => [a.id, a]));
const sameSet = (a, b) =>
  Array.isArray(a) && a.length === b.length && JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/** The engine files the lock pins (sha256 and size), read from the repository's py-engine.lock.json (the pin, not code under test). */
export function lockedEngine(lockFile = path.join(REPO, "apps", "extension", "py-engine.lock.json")) {
  const lock = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  return Object.entries(lock.files).map(([file, v]) => ({ file, sha256: v.sha256, bytes: v.bytes }));
}

/**
 * Each scenario: id, title, the literal expectation in words, and `judge(input, expect)` returning a list of reasons (empty = PASS) or
 * `{ missing }` (a required observation is absent: NOT_RUN). `input` = { report, evidence, buildLog, lock }.
 */
export const PY_ENGINE_SCENARIOS = Object.freeze([
  {
    id: "GJ-PY-ENGINE-GATE-HARNESS",
    title: "The Python-verify harness run itself passed",
    expect: 'report.verdict "PASS" with no failed assertion, and report.python.status "RAN"',
    judge: ({ report }) => {
      const r = [];
      if (report.verdict !== "PASS") r.push(`harness verdict ${report.verdict}`);
      if ((report.failedAssertions ?? []).length > 0) r.push(`failed: ${report.failedAssertions.join(", ")}`);
      return r;
    },
  },
  {
    id: "GJ-PY-ENGINE-IDENTITY-001",
    title: "The engine in the built extension is the lock-pinned engine, and the build routes Python",
    expect: `every engine file in the build has the lock's sha256 and size; the build log says "${BUILD_LOG_INCLUDED}" and "${BUILD_LOG_ROUTING_ON}"`,
    judge: ({ report, buildLog, lock }) => {
      const a = assertionsOf(report).get("python-engine-in-built-extension-matches-lock");
      if (a === undefined) return { missing: "no engine identity observation" };
      if (buildLog === null)
        return { missing: "no engine-build.log (the build's INCLUDED and routing lines cannot be checked)" };
      const r = [];
      const seen = new Map((Array.isArray(a.detail) ? a.detail : []).map((d) => [d.file, d]));
      for (const want of lock) {
        const got = seen.get(want.file);
        if (got?.exists !== true || got.sha256 !== want.sha256 || got.bytes !== want.bytes)
          r.push(
            `${want.file}: expected sha256 ${want.sha256} (${want.bytes} B), observed ${JSON.stringify(got ?? null)}`,
          );
      }
      if (!buildLog.split("\n").some((l) => l.trim() === BUILD_LOG_INCLUDED)) r.push("build log has no INCLUDED line");
      if (!buildLog.split("\n").some((l) => l.trim() === BUILD_LOG_ROUTING_ON))
        r.push("build log has no routing ON line");
      if (/NOT_INCLUDED|content NOT_VERIFIED|py engine: FAIL|py flag: routing OFF/.test(buildLog))
        r.push("build log holds a NOT_INCLUDED, NOT_VERIFIED, FAIL or routing OFF line");
      return r;
    },
  },
  {
    id: "GJ-PY-ENGINE-INDEX-001",
    title: "Three real analyses complete, publish a shard for every Python file and none for the rest",
    expect: `each of the 3 analyses replies complete, indexed ${PY_SHARD_PATHS.length}, skipped 0, published to the store; analyzer ${PY_ANALYZER_ID} ${PY_ANALYZER_VERSION_PREFIX}*; shards exactly [${PY_SHARD_PATHS.join(", ")}]; no shard for ${PY_NON_PYTHON.join(", ")}; repeated analyses byte-identical`,
    judge: ({ report, evidence }) => {
      const runs = evidence.analyses;
      if (!Array.isArray(runs) || runs.length === 0) return { missing: "no analysis was recorded" };
      const r = [];
      if (runs.length !== 3) r.push(`expected 3 analyses, observed ${runs.length}`);
      runs.forEach((x, i) => {
        const p = x.reply ?? {};
        if (p.status !== "complete" || p.indexed !== PY_SHARD_PATHS.length || p.skipped !== 0 || p.cached !== true)
          r.push(`analysis ${i + 1}: reply ${JSON.stringify(p)}`);
        if (
          x.analyzer?.id !== PY_ANALYZER_ID ||
          !String(x.analyzer?.version ?? "").startsWith(PY_ANALYZER_VERSION_PREFIX)
        )
          r.push(`analysis ${i + 1}: analyzer ${JSON.stringify(x.analyzer ?? null)}`);
        if (!sameSet(x.shardPaths, PY_SHARD_PATHS)) r.push(`analysis ${i + 1}: shards ${JSON.stringify(x.shardPaths)}`);
        for (const n of PY_NON_PYTHON)
          if (!(x.absent ?? []).includes(n) || (x.shardPaths ?? []).includes(n))
            r.push(`analysis ${i + 1}: ${n} has a shard`);
      });
      const same = assertionsOf(report).get("python-repeated-analyses-are-byte-identical");
      if (same?.detail?.shardBytesEqual !== true) r.push("repeated analyses were not shown byte-identical");
      return r;
    },
  },
  {
    id: "GJ-PY-ENGINE-DEF-001",
    title: "Go to Definition targets on the fixture, from the real worker's shards",
    expect: `${Object.keys(PY_DEFINITIONS).length} literal use sites each resolve to their declaration (constructor call -> class, alias -> class)`,
    judge: ({ evidence }, expect) => {
      const rows = evidence.definitions;
      if (!Array.isArray(rows) || rows.length === 0) return { missing: "no definition was decoded" };
      const r = [];
      const byFrom = new Map(rows.map((x) => [x.from, x.actual]));
      for (const [from, to] of Object.entries(expect.definitions)) {
        if (!byFrom.has(from)) r.push(`${from}: not observed`);
        else if (byFrom.get(from) !== to) r.push(`${from}: expected ${to}, observed ${byFrom.get(from)}`);
      }
      for (const from of byFrom.keys()) if (!(from in expect.definitions)) r.push(`${from}: unexpected site`);
      return r;
    },
  },
  {
    id: "GJ-PY-ENGINE-REF-001",
    title: "Find references of class Widget is the exact literal set",
    expect: `references of ${WIDGET} are exactly [${PY_WIDGET_REFERENCES.join(", ")}]`,
    judge: ({ evidence }, expect) => {
      const refs = evidence.references;
      if (refs === undefined || !Array.isArray(refs.actual)) return { missing: "no reference set was decoded" };
      const r = [];
      if (refs.definition !== WIDGET) r.push(`declaration observed at ${refs.definition}, expected ${WIDGET}`);
      if (!sameSet(refs.actual, expect.references)) r.push(`observed ${JSON.stringify([...refs.actual].sort())}`);
      return r;
    },
  },
  {
    id: "GJ-PY-ENGINE-EXTERNAL-001",
    title: "A stdlib import is an external target, never a navigable path",
    expect: `${PY_EXTERNAL.at} is "${PY_EXTERNAL.actual}"`,
    judge: ({ report }) => {
      const a = assertionsOf(report).get("python-stdlib-import-is-external");
      if (a === undefined || !Array.isArray(a.detail)) return { missing: "no stdlib observation" };
      const row = a.detail.find((d) => d.at === PY_EXTERNAL.at);
      if (row === undefined) return [`${PY_EXTERNAL.at}: not observed`];
      return row.actual === PY_EXTERNAL.actual ? [] : [`${PY_EXTERNAL.at}: observed ${row.actual}`];
    },
  },
  {
    id: "GJ-PY-ENGINE-CSP-001",
    title: "The Python worker runs under the shipped CSP and cannot reach the network",
    expect:
      "no CSP violation during the analyses; a fetch from inside the worker to the reachable local server is rejected with a CSP signal and 0 server hits; the worker requested nothing outside the extension origin",
    judge: ({ report, evidence }) => {
      const nc = evidence.workerNegativeControl;
      const net = evidence.workerNetwork;
      const quiet = assertionsOf(report).get("python-no-csp-violation-during-the-analyses");
      if (nc === undefined || net === undefined || quiet === undefined)
        return { missing: "no worker network observation" };
      const r = [];
      if (!Array.isArray(quiet.detail) || quiet.detail.length !== 0)
        r.push(`CSP violations during the analyses: ${JSON.stringify(quiet.detail)}`);
      if (nc.verdict !== "BLOCKED_WITH_CSP_SIGNAL" || nc.serverHits !== 0 || !(nc.cspSignalCount > 0))
        r.push(`worker fetch control: ${JSON.stringify(nc)}`);
      if (!Array.isArray(net.nonExtensionOrigin) || net.nonExtensionOrigin.length !== 0)
        r.push(`worker requests outside the extension origin: ${JSON.stringify(net.nonExtensionOrigin)}`);
      return r;
    },
  },
  {
    id: "GJ-PY-ENGINE-CANCEL-001",
    title: "Cancel mid-analysis is acknowledged in budget, publishes nothing, and a fresh worker answers again",
    expect: `cancel acked within ${CANCEL_ACK_BUDGET_MS} ms, job ends unavailable/cancelled with 0 result messages, the worker is gone within ${WORKER_RELEASE_BUDGET_MS} ms; a respawned worker answers complete`,
    judge: ({ report, evidence }) => {
      const cp = evidence.cancelPaused;
      const respawn = assertionsOf(report).get("python-worker-respawns-after-cancel-and-answers-correctly");
      if (cp?.cancel === undefined || respawn === undefined) return { missing: "no cancel observation" };
      const r = [];
      const c = cp.cancel;
      if (cp.pausedObserved !== true) r.push("the job was not shown in flight inside the worker");
      if (c.outcome !== "acked" || !(typeof c.ackMs === "number" && c.ackMs <= CANCEL_ACK_BUDGET_MS))
        r.push(`ack: ${JSON.stringify({ outcome: c.outcome, ackMs: c.ackMs })}`);
      if (c.jobVerdict !== "unavailable/cancelled" || c.resultMessagesAfterCancel !== 0)
        r.push(
          `job after cancel: ${JSON.stringify({ jobVerdict: c.jobVerdict, results: c.resultMessagesAfterCancel })}`,
        );
      if (
        !(
          typeof cp.workerDetachedAfterCancelMs === "number" &&
          cp.workerDetachedAfterCancelMs <= WORKER_RELEASE_BUDGET_MS
        )
      )
        r.push(`worker terminated after ${cp.workerDetachedAfterCancelMs} ms`);
      if (cp.pyWorkerTargetsAliveAfter !== 0) r.push(`${cp.pyWorkerTargetsAliveAfter} worker(s) alive after cancel`);
      const p = respawn.detail?.reply ?? {};
      if (p.status !== "complete" || p.indexed !== PY_SHARD_PATHS.length)
        r.push(`respawned worker reply ${JSON.stringify(p)}`);
      return r;
    },
  },
]);

/** The journey placeholder, reported with every run of this lane so nobody reads an engine PASS as a Python journey PASS. */
export const PY_JOURNEY_GAP = Object.freeze({
  id: "GJ-PY-JOURNEY-001",
  title: "Python index-and-lookup user journey (content script, cards, Open)",
  status: "NOT_RUN",
  mandatory: false,
  reasons: [
    "declared gap: this lane drives the analysis step directly, not the user journey; the fixture journey is judged by cli.mjs --layer g1 --lang python (GJ-PY-*), and the live Python journey (GJ-PY-JOURNEY-001) is NOT_RUN",
  ],
});

/** Literal expectations (a negative control replaces one of them). */
export const PY_EXPECT = Object.freeze({ definitions: PY_DEFINITIONS, references: PY_WIDGET_REFERENCES });

export const PY_CONTROLS = Object.freeze({
  "tamper-def-line": {
    describe: "the expected target of app.py:6:6 run is moved one line down: GJ-PY-ENGINE-DEF-001 must FAIL",
    mustFail: ["GJ-PY-ENGINE-DEF-001"],
    expect: { ...PY_EXPECT, definitions: { ...PY_DEFINITIONS, "app.py:6:6 run": "pkg/core.py:6:8" } },
  },
  "wrong-reference-set": {
    describe: "one reference site is dropped from the expected set: GJ-PY-ENGINE-REF-001 must FAIL",
    mustFail: ["GJ-PY-ENGINE-REF-001"],
    expect: { ...PY_EXPECT, references: PY_WIDGET_REFERENCES.slice(1) },
  },
});

/**
 * Judge one harness output. `input` = { report, evidence, buildLog } (any may be null). Returns the scenario results.
 * No report: BLOCKED (the run crashed or never started). Report but no Python phase: NOT_RUN. Otherwise each scenario is judged.
 */
export function judgePyEngine(input, opts = {}) {
  const lock = opts.lock ?? lockedEngine();
  const expect = opts.expect ?? PY_EXPECT;
  const results = [];
  for (const s of PY_ENGINE_SCENARIOS) {
    const base = { id: s.id, title: s.title, expected: s.expect, mandatory: true };
    if (input.report === null || input.report === undefined) {
      results.push({
        ...base,
        status: "BLOCKED",
        reasons: ["no harness report: the browser run crashed or never started"],
      });
      continue;
    }
    if (input.report.python?.status !== "RAN" || input.evidence === null || input.evidence === undefined) {
      results.push({
        ...base,
        status: "NOT_RUN",
        reasons: [`the Python phase did not run (report.python.status ${input.report.python?.status ?? "absent"})`],
      });
      continue;
    }
    const judged = s.judge({ ...input, lock }, expect);
    if (!Array.isArray(judged)) results.push({ ...base, status: "NOT_RUN", reasons: [judged.missing] });
    else results.push({ ...base, status: judged.length === 0 ? "PASS" : "FAIL", reasons: judged });
  }
  results.push({ ...PY_JOURNEY_GAP, expected: "not defined yet" });
  return results;
}

/** A control is DETECTED only when every scenario it is built to break FAILS (other failures do not count). */
export function pyControlOutcome(name, results) {
  const want = PY_CONTROLS[name].mustFail;
  const byId = new Map(results.map((r) => [r.id, r.status]));
  const missed = want.filter((id) => byId.get(id) !== "FAIL");
  return { control: name, detected: missed.length === 0, missed };
}

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};
const readText = (f) => {
  try {
    return fs.readFileSync(f, "utf8");
  } catch {
    return null;
  }
};

/** The three inputs from a harness output directory. */
export function readPyOutput(dir) {
  return {
    report: readJson(path.join(dir, "report.json")),
    evidence: readJson(path.join(dir, "python-evidence.json")),
    buildLog: readText(path.join(dir, "engine-build.log")),
  };
}

export function parsePyArgs(argv) {
  const a = {
    reuse: null,
    run: false,
    out: null,
    extDir: null,
    swBundle: null,
    chrome: null,
    buildLog: null,
    control: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => {
      if (i + 1 >= argv.length) throw new Error(`${k} needs a value`);
      return argv[++i];
    };
    if (k === "--reuse") a.reuse = v();
    else if (k === "--run") a.run = true;
    else if (k === "--out") a.out = v();
    else if (k === "--ext-dir") a.extDir = v();
    else if (k === "--sw-bundle") a.swBundle = v();
    else if (k === "--chrome") a.chrome = v();
    else if (k === "--build-log") a.buildLog = v();
    else if (k === "--negative-control") a.control = v();
    else throw new Error(`unknown argument ${k}`);
  }
  if (a.run === (a.reuse !== null)) throw new Error("give exactly one of --run or --reuse DIR");
  if (a.run && (a.extDir === null || a.swBundle === null || a.chrome === null))
    throw new Error("--run needs --ext-dir, --sw-bundle and --chrome");
  if (a.control !== null && !(a.control in PY_CONTROLS)) throw new Error(`unknown control ${a.control}`);
  return a;
}

function main(argv) {
  const started = Date.now();
  const a = parsePyArgs(argv);
  const out = path.resolve(a.out ?? fs.mkdtempSync(path.join(os.tmpdir(), "cbx-golden-py-engine-")));
  fs.mkdirSync(out, { recursive: true });
  let dir = a.reuse === null ? null : path.resolve(a.reuse);
  let harnessExit = null;
  if (a.run) {
    dir = path.join(out, "harness");
    fs.mkdirSync(dir, { recursive: true });
    if (a.buildLog !== null) fs.copyFileSync(a.buildLog, path.join(dir, "engine-build.log"));
    const res = spawnSync(process.execPath, [path.join(HERE, "..", "run.mjs")], {
      stdio: "inherit",
      env: {
        ...process.env,
        PY_VERIFY: "1",
        CHROME_BIN: a.chrome,
        EXT_DIR: a.extDir,
        SW_BUNDLE: a.swBundle,
        OUT_DIR: dir,
        PROVENANCE_JSON: "",
      },
    });
    harnessExit = res.status;
  }
  const control = a.control === null ? null : PY_CONTROLS[a.control];
  const results = judgePyEngine(readPyOutput(dir), { expect: control?.expect });
  const v = overall(results);
  const report = {
    schema: 1,
    lane: "python-engine",
    NOTE: "EXPERIMENTAL Python. An engine-in-real-Chrome lane, not a user journey, and no accuracy or support claim. The mandatory LIVE github.com evidence is never substituted by this fixture lane.",
    evidenceSource: a.run ? "fresh-run" : "replayed",
    harnessDir: dir,
    harnessExit,
    status: v.status,
    exitCode: v.exitCode,
    counts: counts(results),
    scenarios: results,
    control: control === null ? null : { name: a.control, ...pyControlOutcome(a.control, results) },
    build: a.extDir === null ? null : buildIdentity(path.resolve(a.extDir)),
    os: osInfo(),
    durationMs: Date.now() - started,
  };
  fs.writeFileSync(path.join(out, "golden-py-engine-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`GOLDEN PYTHON ENGINE LANE  ${v.status}  (exit ${v.exitCode})  evidence: ${report.evidenceSource}`);
  for (const r of results) {
    console.log(`  ${r.status.padEnd(8)} ${r.id}  ${r.title}${r.mandatory ? "" : " (not mandatory)"}`);
    if (r.status !== "PASS") for (const x of r.reasons.slice(0, 4)) console.log(`             - ${x}`);
  }
  console.log("  Python is EXPERIMENTAL; these results make no accuracy claim and are not a user-journey PASS.");
  console.log(`  report: ${path.join(out, "golden-py-engine-report.json")}`);
  if (control !== null) {
    console.log(
      `  control ${a.control}: ${report.control.detected ? "DETECTED" : `NOT DETECTED (${report.control.missed.join(", ")})`}`,
    );
    return report.control.detected ? 0 : 1;
  }
  return v.exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(String(e?.message ?? e));
    process.exit(EXIT.NOT_RUN);
  }
}
