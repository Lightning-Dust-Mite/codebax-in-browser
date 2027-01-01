// Golden journey runner (CIB-102). See docs/engineering/GOLDEN-JOURNEYS.md.
//
//   node tools/chrome-e2e/golden/cli.mjs --layer g1[,g2,g3] [--lang typescript|python] [--scenario ID]... [--out DIR]
//        [--ext-dir DIR] [--chrome BIN] [--port N] [--retries N] [--reuse DIR] [--negative-control NAME]
//
// Exit codes: 0 PASS, 1 FAIL, 2 BLOCKED (infrastructure), 3 NOT_RUN (a mandatory scenario did not run, or nothing was judged).
// With --negative-control the exit code is 0 only when the deliberately broken variant made the SPECIFIC scenarios of controls.mjs FAIL
// (detected), 1 when it did not (an unrelated failure does not count).
// --reuse DIR judges the output directory of an earlier harness run instead of starting a browser (reported as evidenceSource "replayed").

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { controlOutcome } from "./controls.mjs";
import { flowsFromReport, G1_FLOW_KEYS, readHarnessOutput, runHarness, screenshotsOf } from "./g1.mjs";
import { FORBIDDEN_PORTS, runG2 } from "./g2.mjs";
import { PY_FLOW_KEYS, pyFlowsFromReport, tamperedPyExpect } from "./pyJourney.mjs";
import { buildIdentity, counts, evaluate, osInfo, overall, summary } from "./report.mjs";
import { EXPECT, PY_EXPECT, planFor, SCENARIOS } from "./scenarios.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHROME_E2E = path.resolve(HERE, "..");
const REPO = path.resolve(CHROME_E2E, "..", "..");

export function parseArgs(argv) {
  const a = {
    layers: ["g1"],
    ids: [],
    lang: null,
    out: null,
    extDir: null,
    chrome: null,
    port: null, // required for a live (g2) run: no default, so no forbidden port is ever picked
    retries: 1,
    reuse: null,
    control: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => {
      if (i + 1 >= argv.length) throw new Error(`${k} needs a value`);
      return argv[++i];
    };
    if (k === "--layer") a.layers = v().split(",");
    else if (k === "--scenario") a.ids.push(v());
    else if (k === "--lang")
      a.lang = { ts: "typescript", typescript: "typescript", py: "python", python: "python" }[v()] ?? "?";
    else if (k === "--out") a.out = v();
    else if (k === "--ext-dir") a.extDir = v();
    else if (k === "--chrome") a.chrome = v();
    else if (k === "--port") a.port = Number(v());
    else if (k === "--retries") a.retries = Number(v());
    else if (k === "--reuse") a.reuse = v();
    else if (k === "--negative-control") a.control = v();
    else throw new Error(`unknown argument ${k}`);
  }
  if (a.port !== null && (!Number.isInteger(a.port) || a.port < 1024 || FORBIDDEN_PORTS.has(a.port)))
    throw new Error(`--port ${a.port} is not allowed (other sessions use ${[...FORBIDDEN_PORTS].join(", ")})`);
  if (a.lang === "?") throw new Error("--lang is typescript or python");
  for (const l of a.layers) if (!["g1", "g2", "g3"].includes(l)) throw new Error(`unknown layer ${l}`);
  return a;
}

export const CONTROLS = Object.freeze({
  "tamper-line":
    "the expected definition line is changed by one: GJ-TS-RESULT-001 must FAIL (a wrong line is detected)",
  "wrong-commit":
    "the expected Open URL names another commit: GJ-TS-OPEN-001 must FAIL (a wrong-commit URL is detected)",
  "reask-off":
    "the build has the CIB-99 re-ask removed (the finished job no longer drops the held not-indexed answer): GJ-TS-NEXT-001, GJ-TS-NEXT-002 and GJ-TS-RESULT-001 must FAIL",
  "py-reask-off":
    "--lang python: the Python build has the CIB-99 re-ask removed: GJ-PY-NEXT-001, GJ-PY-RESULT-001 and GJ-PY-OPEN-001 must FAIL",
  "py-wrong-commit": "--lang python: the expected Python definition URL names another commit: GJ-PY-OPEN-001 must FAIL",
  "py-tamper-line": "--lang python: the expected Python definition line is changed by one: GJ-PY-OPEN-001 must FAIL",
});

/** Expectations for a control that mutates the EXPECTATION, not the build. */
export function tamperedExpect(name, layer) {
  const e = EXPECT[layer];
  if (name === "tamper-line")
    return { ...e, label: e.label.replace(/line (\d+)\./, (_, n) => `line ${Number(n) + 1}.`) };
  if (name === "wrong-commit")
    return {
      ...e,
      openUrl:
        e.openUrl === null
          ? null
          : e.openUrl.replace(/[0-9a-f]{40}/, (sha) => sha.slice(0, 39) + (sha[39] === "e" ? "f" : "e")),
    };
  return e;
}

/** Change one minified literal in place, requiring exactly one occurrence (the same technique as run.mjs tierAOnRun). */
export function patchFile(dir, file, pattern, replacement) {
  const target = path.join(dir, file);
  const src = fs.readFileSync(target, "utf8");
  const re =
    pattern instanceof RegExp
      ? new RegExp(pattern.source, "g")
      : new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");
  const hits = (src.match(re) ?? []).length;
  if (hits !== 1) throw new Error(`cannot patch ${file}: ${hits} occurrences of ${pattern}, exactly 1 required`);
  fs.writeFileSync(
    target,
    src.replace(re, () => replacement),
  );
}

/** A copy of the build with one literal changed. */
export function patchedCopy(extDir, file, pattern, replacement, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(extDir, dest, { recursive: true });
  patchFile(dest, file, pattern, replacement);
  return dest;
}

export const REASK_OFF = [/onIndexed:[A-Za-z_$][\w$]*\.drop,/, ""];
export const TIER_A_ON = ["servePartialTierA:!1}", "servePartialTierA:!0}"];

function findChrome(explicit) {
  const c = explicit ?? process.env.CHROME_BIN;
  if (c) return c;
  const root = path.join(os.homedir(), ".cache", "codebax-toolchain", "browsers");
  if (fs.existsSync(root))
    for (const d of fs.readdirSync(root).filter((x) => x.startsWith("chromium-"))) {
      const p = path.join(
        root,
        d,
        "chrome-mac-x64",
        "Google Chrome for Testing.app",
        "Contents",
        "MacOS",
        "Google Chrome for Testing",
      );
      if (fs.existsSync(p)) return p;
    }
  return null;
}

const gitSha = () => {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
};

/** Does any selected scenario of the layer need a browser run (a placeholder or declared gap does not)? */
const needsRun = (layer, args) =>
  SCENARIOS.some(
    (s) =>
      planFor(s, layer)?.flows &&
      (!args.ids.length || args.ids.includes(s.id)) &&
      (!args.lang || s.language === args.lang),
  );

/** The Python engine file a Python-routing developer build carries (copyPyEngine); without it the Python journey cannot run. */
export const PY_ENGINE_FILE = path.join("pyright", "codebaxEngine.js");

async function g1(args, outDir, control) {
  const t0 = Date.now();
  // --lang python: the PY_VERIFY harness run (the only one whose build routes Python) and its own report (it has no Tier A child)
  const py = args.lang === "python";
  const flowKeys = py ? PY_FLOW_KEYS : G1_FLOW_KEYS;
  const pyExpect = py ? tamperedPyExpect(control, PY_EXPECT.g1) : undefined;
  if (!needsRun("g1", args))
    return {
      results: evaluate(
        "g1",
        {},
        {
          ids: args.ids.length ? args.ids : undefined,
          language: args.lang ?? undefined,
          pythonBuild: py,
        },
      ),
      gate: [],
      build: null,
      browser: null,
      notes: ["no selected scenario needs the harness: nothing was run"],
      source: "fresh-run",
      durationMs: 0,
      screenshots: [],
    };
  const extSrc = path.resolve(
    args.extDir ?? process.env.EXT_DIR ?? path.join(REPO, "apps/extension/.output/chrome-mv3"),
  );
  let source = "fresh-run";
  const dir = args.reuse === null ? path.join(outDir, "harness") : path.resolve(args.reuse);
  let ext = extSrc;
  let browser = null;
  const notes = [];
  if (args.reuse === null) {
    const chromeBin = findChrome(args.chrome);
    const noEngine = py && fs.existsSync(extSrc) && !fs.existsSync(path.join(extSrc, PY_ENGINE_FILE));
    if (chromeBin === null || !fs.existsSync(extSrc) || noEngine) {
      const why =
        chromeBin === null
          ? "no Chrome for Testing binary (set CHROME_BIN or --chrome)"
          : noEngine
            ? `the build at ${extSrc} has no ${PY_ENGINE_FILE}: build it with CODEBAX_PY_ENGINE_DIR (a Python-routing developer build)`
            : `no built extension at ${extSrc} (run the extension build first)`;
      return {
        results: evaluate("g1", Object.fromEntries(flowKeys.map((k) => [k, { blocked: why }])), {
          ids: args.ids.length ? args.ids : undefined,
          language: args.lang ?? undefined,
          pythonBuild: py,
        }),
        gate: [{ id: "GJ-GATE-G1-HARNESS", status: "BLOCKED", mandatory: true, reasons: [why] }],
        build: null,
        browser,
        notes,
        source,
        durationMs: Date.now() - t0,
        screenshots: [],
      };
    }
    if (control === "reask-off" || control === "py-reask-off")
      ext = patchedCopy(extSrc, "lazy.js", REASK_OFF[0], REASK_OFF[1], path.join(outDir, "ext-reask-off"));
    const swBundle = path.join(outDir, "sw-harness.js");
    execFileSync(process.execPath, [path.join(CHROME_E2E, "bundle.mjs"), swBundle], { stdio: "ignore" });
    for (let attempt = 0; attempt <= args.retries; attempt++) {
      const run = runHarness({
        chromeBin,
        extDir: ext,
        swBundle,
        outDir: dir,
        env: py ? { ...process.env, PY_VERIFY: "1" } : process.env,
      });
      notes.push(
        `harness run ${attempt + 1}: exit ${run.code}${run.signal ? ` signal ${run.signal}` : ""}, ${(run.durationMs / 1000).toFixed(0)} s`,
      );
      if (!readHarnessOutput(dir).crashed) break; // a report exists: a product verdict, never retried
      if (attempt < args.retries) notes.push("no harness report was written (infrastructure); retrying once");
    }
  } else source = "replayed";
  const out = readHarnessOutput(dir);
  browser = out.parent?.chrome ?? null;
  const flowSource = (py ? out.parent : out.child) ?? null;
  const expect = control === "tamper-line" || control === "wrong-commit" ? tamperedExpect(control, "g1") : EXPECT.g1;
  const flows = flowSource === null ? {} : py ? pyFlowsFromReport(flowSource) : flowsFromReport(flowSource);
  if (out.crashed)
    for (const k of flowKeys) flows[k] = { blocked: "the harness wrote no report (browser or harness crash)" };
  if (py)
    notes.push(
      "Python is EXPERIMENTAL (developer-preview build, accuracy NOT_VERIFIED, no support claim); fixture evidence never substitutes for live github.com evidence",
    );
  const results = evaluate("g1", flows, {
    ids: args.ids.length ? args.ids : undefined,
    language: args.lang ?? undefined,
    expect,
    pyExpect,
    pythonBuild: py,
  });
  const gate = [
    {
      id: "GJ-GATE-G1-HARNESS",
      title: py
        ? "The existing hosted harness verdict (all of its assertions, the PY_VERIFY run)"
        : "The existing hosted harness verdict (all of its assertions, both runs)",
      layer: "g1",
      mandatory: true,
      status: out.crashed ? "BLOCKED" : out.parent.verdict === "PASS" ? "PASS" : "FAIL",
      reasons: out.crashed
        ? ["no report.json"]
        : out.parent.verdict === "PASS"
          ? []
          : [`failed assertions: ${(out.parent.failedAssertions ?? []).join(", ")}`],
      expected: "harness VERDICT PASS",
      observed: out.crashed
        ? null
        : { verdict: out.parent.verdict, assertions: out.parent.assertions.length, finishedMs: out.parent.finishedMs },
      screenshots: [],
    },
  ];
  return {
    results,
    gate,
    build: fs.existsSync(ext) ? buildIdentity(ext) : null,
    browser,
    notes,
    source,
    durationMs: Date.now() - t0,
    screenshots: out.parent ? screenshotsOf(dir) : [],
  };
}

async function g2(args, outDir, control) {
  if (args.port === null) throw new Error("--layer g2 needs an explicit --port (not 9333, 9339, 9340, 3333 or 9350)");
  const t0 = Date.now();
  if (!needsRun("g2", args))
    return {
      results: evaluate("g2", {}, { ids: args.ids.length ? args.ids : undefined, language: args.lang ?? undefined }),
      gate: [],
      build: null,
      browser: null,
      notes: ["no selected scenario needs a live run"],
      source: "fresh-run",
      durationMs: 0,
      screenshots: [],
    };
  const extSrc = path.resolve(
    args.extDir ?? process.env.EXT_DIR ?? path.join(REPO, "apps/extension/.output/chrome-mv3"),
  );
  const chromeBin = findChrome(args.chrome);
  const py = args.lang === "python"; // the live Python journey (CIB-45) needs a Python-routing build and only runs when asked for
  const modes = [
    ...new Set(
      SCENARIOS.filter(
        (s) =>
          (!args.ids.length || args.ids.includes(s.id)) &&
          (!args.lang || s.language === args.lang) &&
          (py || planFor(s, "g2")?.needs !== "python-build"),
      ).flatMap((s) => planFor(s, "g2")?.flows ?? []),
    ),
  ]; // only the live flows the selection needs: every flow costs GitHub API calls
  const wanted = args.ids.length ? args.ids : null;
  const ids = wanted ?? undefined;
  const expect = control === "tamper-line" || control === "wrong-commit" ? tamperedExpect(control, "g2") : EXPECT.g2;
  let res;
  let build = null;
  const noEngine = py && fs.existsSync(extSrc) && !fs.existsSync(path.join(extSrc, PY_ENGINE_FILE));
  if (chromeBin === null || !fs.existsSync(extSrc) || noEngine) {
    const why =
      chromeBin === null
        ? "no Chrome for Testing binary"
        : noEngine
          ? `the build at ${extSrc} has no ${PY_ENGINE_FILE}: a Python-routing developer build is required`
          : `no built extension at ${extSrc}`;
    res = {
      flows: Object.fromEntries(modes.map((m) => [m, { blocked: why }])),
      screenshots: {},
      browser: null,
      notes: [why],
    };
  } else {
    // the journey runs on the Tier A switch-ON variant (experimental label); a negative control may also remove the re-ask
    // the Python journey runs on the build as shipped to the developer (routing ON, no Tier A patch: Tier A is the TypeScript partial mode)
    let ext = py
      ? extSrc
      : patchedCopy(extSrc, "background.js", TIER_A_ON[0], TIER_A_ON[1], path.join(outDir, "ext-tier-a-on"));
    if (control === "reask-off" && !py) patchFile(ext, "lazy.js", REASK_OFF[0], REASK_OFF[1]);
    build = buildIdentity(ext);
    ext = path.resolve(ext);
    res = await runG2({ modes, chromeBin, extDir: ext, outDir, port: args.port, retries: args.retries });
  }
  const results = evaluate("g2", res.flows, {
    ids,
    language: args.lang ?? undefined,
    expect,
    screenshots: res.screenshots,
    pythonBuild: py && !noEngine && chromeBin !== null && fs.existsSync(extSrc),
  });
  return {
    results,
    gate: [],
    build,
    browser: res.browser,
    notes: res.notes,
    source: "fresh-run",
    durationMs: Date.now() - t0,
    screenshots: Object.values(res.screenshots).flat(),
  };
}

function g3(args) {
  const results = evaluate("g3", {}, { ids: args.ids.length ? args.ids : undefined, language: args.lang ?? undefined });
  return {
    results,
    gate: [],
    build: null,
    browser: null,
    notes: ["G3 (real device) has no lane yet: placeholder, NOT_RUN"],
    source: "fresh-run",
    durationMs: 0,
    screenshots: [],
  };
}

export async function main(argv) {
  const args = parseArgs(argv);
  if (args.control !== null && !(args.control in CONTROLS))
    throw new Error(`unknown negative control ${args.control}; known: ${Object.keys(CONTROLS).join(", ")}`);
  if (args.control !== null && args.control.startsWith("py-") !== (args.lang === "python"))
    throw new Error(
      `negative control ${args.control} ${args.lang === "python" ? "is not a Python control" : "needs --lang python"}`,
    );
  const outDir = path.resolve(
    args.out ?? process.env.GOLDEN_OUT_DIR ?? path.join(os.tmpdir(), `golden-journey-${Date.now()}`),
  );
  fs.mkdirSync(outDir, { recursive: true });
  const started = Date.now();
  const parts = [];
  for (const layer of args.layers) parts.push({ layer, ...(await { g1, g2, g3 }[layer](args, outDir, args.control)) });
  const scenarios = parts.flatMap((p) => [...p.gate, ...p.results]);
  const { status, exitCode } = overall(scenarios);
  const report = {
    schema: 1,
    kind: "golden-journey",
    layer: args.layers.join(","),
    status,
    exitCode,
    evidenceSource: parts.every((p) => p.source === "fresh-run") ? "fresh-run" : "replayed",
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    gitSha: gitSha(),
    build: parts.find((p) => p.build)?.build ?? null,
    browser: parts.find((p) => p.browser)?.browser ?? null,
    os: osInfo(),
    notes: parts.flatMap((p) => p.notes),
    screenshots: parts.flatMap((p) => p.screenshots),
    counts: counts(scenarios),
    scenarios,
    experimental: "Tier A partial behaviour is experimental; no accuracy claim is made.",
  };
  let code = exitCode;
  if (args.control !== null) {
    const outcome = controlOutcome(args.control, scenarios);
    const { detected } = outcome;
    report.negativeControl = { name: args.control, description: CONTROLS[args.control], ...outcome };
    code = detected ? 0 : 1;
  }
  fs.writeFileSync(path.join(outDir, "golden-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(summary(report));
  if (report.negativeControl)
    console.log(
      `  NEGATIVE CONTROL ${args.control}: ${report.negativeControl.detected ? `DETECTED (${report.negativeControl.expectedFailures.join(", ")} FAILED as required)` : `NOT DETECTED (suite was ${status}; expected FAIL on ${report.negativeControl.expectedFailures.join(", ")}; not failed: ${[...report.negativeControl.missing, ...report.negativeControl.notFailed].join(", ")})`}`,
    );
  console.log(`  report: ${path.join(outDir, "golden-report.json")}`);
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (c) => process.exit(c),
    (e) => {
      console.error(`golden: ${e.message}`);
      process.exit(2);
    },
  );
}
