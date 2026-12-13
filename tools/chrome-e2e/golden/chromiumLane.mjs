// CIB-109: Chromium-family lane of the golden journeys. Node >= 22, no dependencies, never downloads a browser.
//
//   node tools/chrome-e2e/golden/chromiumLane.mjs --browser cft|chrome|edge|brave|arc [--binary PATH] [--plan] [--out DIR]
//        [--port N] [--scenario ID]... [--negative-control NAME] [--ext-dir DIR]
//
// The lane runs the SAME shared golden registry (scenarios.mjs, via cli.mjs --layer g1) against a selectable Chromium-family binary. It adds
// only: binary resolution (explicit path, per-browser env var, default install location), a version probe, and a per-browser report.
// Absent binary: every scenario is NOT_RUN (never PASS). Binary present but it will not start: BLOCKED. Only a fresh judged run of the
// shared runner can produce PASS, and the lane never upgrades a status it did not receive from that run.
// Exit codes follow report.mjs EXIT: 0 PASS, 1 FAIL, 2 BLOCKED, 3 NOT_RUN.
//
// Known limit: recent branded Chrome/Edge builds ignore --load-extension for command-line loaded extensions; such a build fails the
// harness and is reported BLOCKED/FAIL by the shared runner, never PASS. Chrome for Testing is the reference lane.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { plansFor } from "./browsers.mjs";
import { FORBIDDEN_PORTS } from "./g2.mjs";
import { EXIT } from "./report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "cli.mjs");

const MAC_APPS = "/Applications";
const macBin = (app, exe) => path.join(MAC_APPS, `${app}.app`, "Contents", "MacOS", exe);

/** Selectable Chromium-family browsers: env var that names the binary, and the default macOS install location (null: none known). */
export const CHROMIUM_KINDS = Object.freeze({
  cft: { name: "Chrome for Testing", env: "CHROME_BIN", defaults: () => cftDefaults() },
  chrome: {
    name: "Google Chrome",
    env: "CHROME_INSTALLED_BIN",
    defaults: () => [macBin("Google Chrome", "Google Chrome")],
  },
  edge: { name: "Microsoft Edge", env: "EDGE_BIN", defaults: () => [macBin("Microsoft Edge", "Microsoft Edge")] },
  brave: {
    name: "Brave",
    env: "BRAVE_BIN",
    defaults: () => [macBin("Brave Browser", "Brave Browser")],
  },
  arc: { name: "Arc", env: "ARC_BIN", defaults: () => [macBin("Arc", "Arc")] },
});

function cftDefaults() {
  const root = path.join(os.homedir(), ".cache", "codebax-toolchain", "browsers");
  const exe = ["chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"];
  try {
    return fs
      .readdirSync(root)
      .filter((d) => d.startsWith("chromium-"))
      .map((d) => path.join(root, d, ...exe));
  } catch {
    return [];
  }
}

/**
 * Resolve the binary of `kind`: explicit path, else the kind's env var, else its default locations. Nothing is downloaded.
 * @returns {{ path: string|null, source: "explicit"|"env"|"default"|"absent" }}
 */
export function resolveBinary(kind, { binary = null, env = process.env, exists = fs.existsSync } = {}) {
  const k = CHROMIUM_KINDS[kind];
  if (k === undefined) throw new Error(`unknown browser ${kind}; known: ${Object.keys(CHROMIUM_KINDS).join(", ")}`);
  if (binary !== null) return exists(binary) ? { path: binary, source: "explicit" } : { path: null, source: "absent" };
  const fromEnv = env[k.env];
  if (fromEnv) return exists(fromEnv) ? { path: fromEnv, source: "env" } : { path: null, source: "absent" };
  const hit = k.defaults().find((p) => exists(p));
  return hit === undefined ? { path: null, source: "absent" } : { path: hit, source: "default" };
}

/** `<binary> --version`; null when it cannot be started or prints nothing. The raw path is never put in a report (see binaryIdentity). */
export function probeVersion(bin, spawn = spawnSync) {
  const r = spawn(bin, ["--version"], { encoding: "utf8", timeout: 15000 });
  if (r.error || r.status !== 0) return null;
  const m = /(\d+\.\d+\.\d+(?:\.\d+)?)/.exec(String(r.stdout ?? ""));
  return m === null ? null : m[1];
}

/** Path hash instead of the path: the report records which binary ran without leaking the home directory or user name. */
export const binaryPathHash = (bin) => crypto.createHash("sha256").update(path.resolve(bin)).digest("hex");

export function assertAllowedPort(port) {
  if (!Number.isInteger(port) || port < 1024 || FORBIDDEN_PORTS.has(port))
    throw new Error(`--port ${port} is not allowed (other sessions use ${[...FORBIDDEN_PORTS].join(", ")})`);
  return port;
}

export function parseLaneArgs(argv) {
  const a = { browser: "cft", binary: null, plan: false, out: null, port: null, ids: [], control: null, extDir: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--plan") {
      a.plan = true;
      continue;
    }
    if (i + 1 >= argv.length) throw new Error(`${k} needs a value`);
    const v = argv[++i];
    if (k === "--browser") a.browser = v;
    else if (k === "--binary") a.binary = v;
    else if (k === "--out") a.out = v;
    else if (k === "--port") a.port = assertAllowedPort(Number(v));
    else if (k === "--scenario") a.ids.push(v);
    else if (k === "--negative-control") a.control = v;
    else if (k === "--ext-dir") a.extDir = v;
    else throw new Error(`unknown argument ${k}`);
  }
  if (!(a.browser in CHROMIUM_KINDS)) throw new Error(`unknown browser ${a.browser}`);
  return a;
}

/** Every registry scenario with a status for a lane that made no judged run: `status` is NOT_RUN or BLOCKED, never PASS. */
export function unrunResults(status, reason) {
  if (status !== "NOT_RUN" && status !== "BLOCKED") throw new Error(`a lane without a run cannot be ${status}`);
  return plansFor("chromium").map(({ scenario, plan }) => ({
    id: scenario.id,
    title: scenario.title,
    status,
    mandatory: false,
    reasons: [plan.runnable ? reason : `declared gap: ${plan.gap}; ${reason}`],
  }));
}

/**
 * Merge a shared-runner report into the lane's full id list. A registry id the runner did not report is NOT_RUN; a reported status is
 * kept exactly (never upgraded). Runner entries for ids outside the registry (its own gate entries) are kept under `gate`.
 */
export function mergeRunnerReport(runnerReport) {
  const byId = new Map((runnerReport?.scenarios ?? []).map((s) => [s.id, s]));
  const registry = plansFor("chromium").map(({ scenario }) => scenario.id);
  // a scenario the plan says is runnable but the runner did not report is a MANDATORY NOT_RUN: it holds the lane below PASS
  const runnable = new Set(
    plansFor("chromium")
      .filter(({ plan }) => plan.runnable)
      .map(({ scenario }) => scenario.id),
  );
  const scenarios = unrunResults("NOT_RUN", "the shared runner did not report this scenario").map(
    (blank) => byId.get(blank.id) ?? { ...blank, mandatory: runnable.has(blank.id) },
  );
  const gate = (runnerReport?.scenarios ?? []).filter((s) => !registry.includes(s.id));
  return { scenarios, gate };
}

/** Lane verdict. PASS needs a fresh run, every mandatory entry PASS and at least one; any FAIL > BLOCKED > NOT_RUN. */
export function laneOverall(entries, { fresh }) {
  const rank = (s) => entries.some((e) => e.status === s);
  const mandatory = entries.filter((e) => e.mandatory);
  let status;
  if (rank("FAIL")) status = "FAIL";
  else if (rank("BLOCKED")) status = "BLOCKED";
  else if (!fresh || mandatory.length === 0 || mandatory.some((e) => e.status !== "PASS")) status = "NOT_RUN";
  else status = "PASS";
  return { status, exitCode: EXIT[status] };
}

const defaultRunner = (args, bin, outDir) => {
  const cliArgs = [CLI, "--layer", "g1", "--chrome", bin, "--out", outDir];
  if (args.extDir) cliArgs.push("--ext-dir", args.extDir);
  if (args.control) cliArgs.push("--negative-control", args.control);
  if (args.port !== null) cliArgs.push("--port", String(args.port));
  for (const id of args.ids) cliArgs.push("--scenario", id);
  const r = spawnSync(process.execPath, cliArgs, { stdio: "inherit" });
  const file = path.join(outDir, "golden-report.json");
  return { code: r.status, report: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null };
};

/**
 * @param {ReturnType<typeof parseLaneArgs>} args
 * @param {{ resolve?: typeof resolveBinary, probe?: typeof probeVersion, run?: typeof defaultRunner, now?: () => Date }} [deps]
 */
export function runLane(args, deps = {}) {
  const resolve = deps.resolve ?? resolveBinary;
  const probe = deps.probe ?? probeVersion;
  const run = deps.run ?? defaultRunner;
  const kind = CHROMIUM_KINDS[args.browser];
  const found = resolve(args.browser, { binary: args.binary });
  const browser = {
    kind: args.browser,
    name: kind.name,
    version: null,
    binaryPathSha256: found.path === null ? null : binaryPathHash(found.path),
    source: found.source,
  };
  const head = { schema: 1, kind: "golden-chromium-lane", ticket: "CIB-109", browser };
  const finish = (scenarios, gate, fresh, extra = {}) => {
    const verdict = laneOverall([...gate, ...scenarios], { fresh });
    return { ...head, ...extra, verdict, scenarios, gate };
  };
  if (found.path === null)
    return finish(
      unrunResults("NOT_RUN", `no ${kind.name} binary found (set ${kind.env} or --binary; nothing is downloaded)`),
      [],
      false,
    );
  browser.version = probe(found.path);
  if (browser.version === null)
    return finish(
      unrunResults("BLOCKED", `${kind.name} did not report a version (--version failed): the binary will not start`),
      [],
      false,
    );
  if (args.plan) return finish(unrunResults("NOT_RUN", "--plan: the lane was not run"), [], false, { plan: true });
  const outDir = path.resolve(args.out ?? path.join(os.tmpdir(), `golden-chromium-lane-${args.browser}-${Date.now()}`));
  fs.mkdirSync(outDir, { recursive: true });
  const { report } = run(args, found.path, outDir);
  if (report === null)
    return finish(unrunResults("BLOCKED", "the shared runner wrote no report (browser or harness crash)"), [], false);
  const { scenarios, gate } = mergeRunnerReport(report);
  return finish(scenarios, gate, report.evidenceSource === "fresh-run", {
    runnerStatus: report.status,
    negativeControl: report.negativeControl ?? null,
    counts: report.counts,
  });
}

function main() {
  const args = parseLaneArgs(process.argv.slice(2));
  const result = runLane(args);
  console.log(
    `CHROMIUM LANE ${result.browser.name} ${result.browser.version ?? "(no version)"}: ${result.verdict.status}`,
  );
  for (const s of result.scenarios) console.log(`  ${s.status.padEnd(8)} ${s.id}`);
  if (args.out) {
    fs.mkdirSync(path.resolve(args.out), { recursive: true });
    fs.writeFileSync(
      path.join(path.resolve(args.out), "chromium-lane-report.json"),
      `${JSON.stringify(result, null, 2)}\n`,
    );
  }
  process.exitCode = result.verdict.exitCode;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
