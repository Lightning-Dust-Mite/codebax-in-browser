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
 * One run result. `outcome` is `complete` only when every case reached its boundary and ran to its end; a case that could not reach its
 * boundary is NOT_RUN, never PASS. `verdict` is PASS only for a complete run with no failed assertion.
 */
export function summarize({ assertions, cases }) {
  const notRun = cases.filter((c) => c.status === "NOT_RUN");
  const errored = cases.filter((c) => c.status === "ERROR");
  const failed = assertions.filter((a) => a.status === "FAIL");
  const complete = notRun.length === 0 && errored.length === 0;
  return {
    outcome: complete ? "complete" : "incomplete",
    verdict: complete && failed.length === 0 ? "PASS" : failed.length > 0 || errored.length > 0 ? "FAIL" : "NOT_RUN",
    passed: assertions.length - failed.length,
    failed: failed.length,
    casesNotRun: notRun.length,
    casesErrored: errored.length,
  };
}
