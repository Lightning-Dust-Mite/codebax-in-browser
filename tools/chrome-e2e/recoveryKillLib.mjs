// Pure helpers of the CIB-42 real-browser kill-recovery run (recoveryKillRun.mjs). No I/O, so node:test covers them without a browser
// (recoveryKill.test.mjs). Design: docs/engineering/proposals/CIB-42-real-browser-kill-harness.md.

import { assertion, FORBIDDEN_PORTS, isForbiddenPort } from "./storeQuotaLib.mjs";

export { assertion, FORBIDDEN_PORTS, isForbiddenPort };

/**
 * The put boundaries of apps/extension/src/store/shardStore.ts (`PUT_PHASES`), in order. recoveryKill.test.mjs fails if this list and the
 * source disagree, so a new phase cannot be added without a case here.
 */
export const PUT_PHASES = ["planned", "evicted", "tx1-writing", "tx1-committed", "tx2-publishing", "published"];

/**
 * What a reader must see for the killed key after the browser restarts. A put becomes visible only when the manifest is rewritten as
 * complete (transaction 2), so a kill at or before `tx2-publishing` (that transaction never commits) leaves the key absent; a kill at
 * `published` (reported after the commit) leaves it whole.
 */
export function expectedAfterKill(phase) {
  if (!PUT_PHASES.includes(phase)) throw new Error(`unknown put phase: ${phase}`);
  return phase === "published" ? "complete" : "absent";
}

/** `--out <path>` is required; `--phase <name>` (repeatable) limits the run to those boundaries. Anything else is refused. */
export function parseArgs(argv) {
  const args = { out: undefined, phases: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out" && i + 1 < argv.length) args.out = argv[++i];
    else if (argv[i] === "--phase" && i + 1 < argv.length && PUT_PHASES.includes(argv[i + 1]))
      args.phases.push(argv[++i]);
    else throw new Error(`unknown or incomplete argument: ${argv[i]}`);
  }
  if (args.out === undefined || args.out === "")
    throw new Error(`usage: recoveryKillRun.mjs --out <results.json> [--phase <${PUT_PHASES.join("|")}>]...`);
  return {
    out: args.out,
    phases: args.phases.length === 0 ? [...PUT_PHASES] : PUT_PHASES.filter((p) => args.phases.includes(p)),
  };
}

/**
 * Problems in a raw dump of the database after a restart ({ manifests: [{id,state,shardCount}], shardCounts: {id: n} }). A `writing`
 * record is residue of an abandoned put: readers treat it as absent and it is swept after STALE_WRITE_MS, so it is allowed here (and
 * listed in `residue`) unless `allowWriting` is false. A published manifest must have every shard; shards without a manifest are an orphan.
 * Shards of a `writing` record are residue too, not an orphan.
 */
export function recoveryProblems(raw, { allowWriting = true } = {}) {
  const problems = [];
  const residue = [];
  const ids = new Set(raw.manifests.map((m) => m.id));
  for (const m of raw.manifests) {
    const stored = raw.shardCounts[m.id] ?? 0;
    if (m.state === "writing") {
      (allowWriting ? residue : problems).push(
        `writing record${allowWriting ? "" : " left"}: ${m.id} (${stored}/${m.shardCount} shards)`,
      );
    } else if (stored !== m.shardCount)
      problems.push(`${m.id}: ${stored} shards stored, manifest says ${m.shardCount}`);
  }
  for (const id of Object.keys(raw.shardCounts))
    if (!ids.has(id)) problems.push(`orphan shards without a manifest: ${id}`);
  return { problems, residue };
}

/**
 * Visibility of the killed key through the real read path with default policy. `listed` says whether `list()` returned it, `shards` is
 * one `{ok, match}` result per shard. Returns the problems against `expectedAfterKill(phase)` (empty = as required).
 */
export function visibilityProblems(phase, { listed, shards }) {
  const problems = [];
  const visible = shards.filter((s) => s.ok).length;
  if (expectedAfterKill(phase) === "absent") {
    if (listed) problems.push("a snapshot killed before publication is listed");
    if (visible > 0) problems.push(`${visible} shard(s) of an unpublished snapshot are readable`);
  } else {
    if (!listed) problems.push("a snapshot killed after publication is not listed");
    const bad = shards.filter((s) => !s.ok || s.match !== true).length;
    if (bad > 0)
      problems.push(
        `${bad} of ${shards.length} shard(s) of the published snapshot are missing or differ from the original`,
      );
  }
  return problems;
}

/**
 * Quota accounting after the rerun: the store's own byte total must equal the sum of its published manifests and the bytes of the
 * snapshots that should exist (a clean run of the same puts), and the manifest and shard counts must match too.
 */
export function accountingProblems({ totalBytes, raw, expected }) {
  const problems = [];
  const sum = raw.manifests.filter((m) => m.state !== "writing").reduce((a, m) => a + m.bytes, 0);
  const shardTotal = Object.values(raw.shardCounts).reduce((a, n) => a + n, 0);
  if (totalBytes !== sum) problems.push(`totalBytes ${totalBytes} != sum of published manifests ${sum}`);
  if (totalBytes !== expected.bytes) problems.push(`totalBytes ${totalBytes} != clean run ${expected.bytes}`);
  if (raw.manifests.length !== expected.snapshots)
    problems.push(`${raw.manifests.length} manifests, clean run has ${expected.snapshots}`);
  if (shardTotal !== expected.shards) problems.push(`${shardTotal} shards stored, clean run has ${expected.shards}`);
  return problems;
}

/** Goal rows this harness does not prove. They are reported as such in every result; none is ever PASS from this run. */
export const GOALS = {
  "browser-kill-at-put-phase": "see assertions (store level, real Chrome, SIGKILL of the started PID)",
  "service-worker-terminate":
    "NOT_RUN: needs the built extension and the heavy lane (product-path mode of the proposal)",
  "offscreen-close": "NOT_RUN: needs the built extension and the heavy lane (product-path mode of the proposal)",
  "cancel-ack-250ms": "NOT_RUN: acceptance 4 latency in a real browser",
  "kill-at-analyzer-boundaries": "NOT_RUN: downloading, extracting and analyzing are not reachable at store level",
  "quota-exceeded": "see storeQuotaRun.mjs (PR #487)",
};

/**
 * One run result. `outcome` is `complete` only when every put phase was selected, every case reached its boundary and ran to its end; a
 * case that could not reach its boundary, or a phase left out by `--phase`, is NOT_RUN, never PASS. `verdict` is PASS only for a complete
 * run with no failed assertion; a clean subset run is NOT_VERIFIED (it proves only the phases in `phaseVerdicts` that say PASS).
 */
export function summarize({ assertions, cases, phases = PUT_PHASES }) {
  const notRun = cases.filter((c) => c.status === "NOT_RUN");
  const errored = cases.filter((c) => c.status === "ERROR");
  const failed = assertions.filter((a) => a.status === "FAIL");
  const phasesNotSelected = PUT_PHASES.filter((p) => !phases.includes(p));
  const complete = notRun.length === 0 && errored.length === 0 && phasesNotSelected.length === 0;
  const phaseVerdicts = Object.fromEntries(
    PUT_PHASES.map((p) => {
      const c = cases.find((x) => x.phase === p);
      if (!phases.includes(p) || c === undefined || c.status === "NOT_RUN") return [p, "NOT_RUN"];
      if (c.status === "ERROR") return [p, "ERROR"];
      return [p, assertions.some((a) => a.case === c.id && a.status === "FAIL") ? "FAIL" : "PASS"];
    }),
  );
  let verdict = "NOT_RUN";
  if (failed.length > 0 || errored.length > 0) verdict = "FAIL";
  else if (complete) verdict = "PASS";
  else if (phasesNotSelected.length > 0 && notRun.length === 0) verdict = "NOT_VERIFIED";
  return {
    outcome: complete ? "complete" : "incomplete",
    verdict,
    passed: assertions.length - failed.length,
    failed: failed.length,
    casesNotRun: notRun.length,
    casesErrored: errored.length,
    phasesNotSelected,
    phaseVerdicts,
  };
}

/** Parses the two lines of a `DevToolsActivePort` file. Throws on a half-written or malformed file instead of building a bad URL. */
export function parseDevToolsActivePort(text) {
  const [portLine = "", wsPath = ""] = String(text).trim().split("\n");
  const port = Number(portLine.trim());
  if (!/^\d+$/.test(portLine.trim()) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(`invalid DevToolsActivePort port: ${JSON.stringify(portLine)}`);
  const p = wsPath.trim();
  if (!p.startsWith("/devtools/") || p.length <= "/devtools/".length)
    throw new Error(`invalid DevToolsActivePort path: ${JSON.stringify(wsPath)}`);
  return { port, wsPath: p };
}

/**
 * Reads the debug endpoint of the Chrome this script started. A missing or half-written file is retried (bounded: `attempts` x
 * `delayMs`); a forbidden port is fatal at once. `read` returns the file text (or throws), `sleep` waits.
 */
export async function readDebugWsUrl({ read, sleep, attempts = 100, delayMs = 200 }) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      const { port, wsPath } = parseDevToolsActivePort(read());
      if (isForbiddenPort(port)) {
        const e = new Error(`chrome picked forbidden debug port ${port}`);
        e.fatal = true;
        throw e;
      }
      return `ws://127.0.0.1:${port}${wsPath}`;
    } catch (e) {
      if (e.fatal) throw e;
      last = e;
      await sleep(delayMs);
    }
  }
  throw new Error(`chrome did not expose a valid debug port (${last?.message ?? "no attempt"})`);
}

/**
 * Starts a browser and connects to it. Anything that fails after the spawn kills ONLY the child handle this call spawned (never by name or
 * foreign pid) and drops it from `children`. `spawnChrome()` returns the ChildProcess, `readWsUrl()` the endpoint, `connect(url)` a Cdp.
 */
export async function launchGuarded({ spawnChrome, readWsUrl, connect, children }) {
  const chrome = spawnChrome();
  children.add(chrome);
  chrome.once?.("exit", () => children.delete(chrome));
  let cdp;
  let ok = false;
  try {
    cdp = await connect(await readWsUrl());
    const product = (await cdp.send("Browser.getVersion")).product;
    ok = true;
    return { chrome, cdp, product };
  } finally {
    if (!ok) {
      try {
        cdp?.close();
      } catch {
        // socket already gone
      }
      chrome.kill("SIGKILL");
      children.delete(chrome);
    }
  }
}

/** Kills every tracked child (the handles this script spawned) and removes every tracked temp profile. Best effort, never throws. */
export function cleanupTracked({ children, profiles, rm }) {
  for (const c of children) {
    try {
      c.kill("SIGKILL");
    } catch {
      // already gone
    }
  }
  children.clear();
  for (const p of profiles) {
    try {
      rm(p);
    } catch {
      // best effort
    }
  }
  profiles.clear();
}

const installed = new WeakSet();

/** Installs SIGINT/SIGTERM handlers on `proc` once: clean up what this script started, then exit non-zero. */
export function installSignalHandlers({ proc, cleanup }) {
  if (installed.has(proc)) return false;
  installed.add(proc);
  for (const [sig, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ])
    proc.on(sig, () => {
      cleanup();
      proc.exit(code);
    });
  return true;
}
