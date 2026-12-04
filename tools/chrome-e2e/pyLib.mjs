// Pure helpers of the hosted real-Chrome Python verification (CIB-29 PR I2). No I/O: node:test covers them without a browser
// (pyLib.test.mjs). The browser-driving phase is pyPhase.mjs.

import { occurrenceAt, tableOf } from "./lib.mjs";
import {
  locate,
  PY_ALL_STRING_LINE,
  PY_EXPECTED_DEFINITIONS,
  PY_EXPECTED_EXTERNAL,
  PY_EXPECTED_REFERENCES,
} from "./pyFixture.mjs";

/** The cancel-ack budget of ADR-0002 (client `cancelAckMs`) and the release budget (client `releaseMs`). */
export const ACK_BUDGET_MS = 250;
export const RELEASE_BUDGET_MS = 30_000;

/** Decoded shards by the file each describes. */
export const SHARDS_BY_FILE = (shards) => new Map(shards.map((s) => [s.file, s]));

/**
 * Check every expected definition against decoded shards. Returns one row per expectation:
 * `{ ok, from, expected, actual }`. Positions come from the literal fixture, never from engine output.
 */
export function evaluateDefinitions(shards) {
  const byFile = SHARDS_BY_FILE(shards);
  return PY_EXPECTED_DEFINITIONS.map((e) => {
    const col = locate(e.from.file, e.from.line, e.from.token, e.from.nth);
    const tcol = locate(e.to.file, e.to.line, e.to.token, e.to.nth);
    const occ = byFile.has(e.from.file) ? occurrenceAt(byFile.get(e.from.file), e.from.line, col) : undefined;
    const ok =
      occ?.kind === "definition" &&
      occ.target.path === e.to.file &&
      occ.target.line === e.to.line &&
      occ.target.start === tcol;
    return {
      ok,
      from: `${e.from.file}:${e.from.line}:${col} ${e.from.token}`,
      expected: `${e.to.file}:${e.to.line}:${tcol}`,
      actual:
        occ === undefined
          ? "no occurrence"
          : occ.kind === "definition"
            ? `${occ.target.path}:${occ.target.line}:${occ.target.start}`
            : occ.kind,
    };
  });
}

/** Each expected stdlib import must be an `external` occurrence (no path, never navigable). */
export function evaluateExternal(shards) {
  const byFile = SHARDS_BY_FILE(shards);
  return PY_EXPECTED_EXTERNAL.map((e) => {
    const col = locate(e.file, e.line, e.token, e.nth);
    const occ = byFile.has(e.file) ? occurrenceAt(byFile.get(e.file), e.line, col) : undefined;
    return {
      ok: occ?.kind === "external" && occ.target === null,
      at: `${e.file}:${e.line}:${col} ${e.token}`,
      actual: occ === undefined ? "no occurrence" : occ.kind,
    };
  });
}

/**
 * The exact set of occurrences whose target is the declaration of `Widget`. The declaration's own identifier is removed from the actual
 * set before comparing (and reported as `declarationSelf`), because whether the Python overlay lists a declaration as an occurrence of
 * itself is an observation, not an expectation.
 */
export function evaluateReferences(shards) {
  const t = PY_EXPECTED_REFERENCES.target;
  const tKey = `${t.file}:${t.line}:${locate(t.file, t.line, t.token, t.nth)}`;
  const selfKey = (() => {
    const s = PY_EXPECTED_REFERENCES.declarationSelf;
    return `${s.file}:${s.line}:${locate(s.file, s.line, s.token, s.nth)}`;
  })();
  const all = tableOf(shards)
    .filter((r) => r.target === tKey)
    .map((r) => `${r.file}:${r.line}:${r.start}`)
    .sort();
  const declarationSelf = all.includes(selfKey);
  const actual = all.filter((k) => k !== selfKey);
  const expected = PY_EXPECTED_REFERENCES.sites
    .map((s) => `${s.file}:${s.line}:${locate(s.file, s.line, s.token, s.nth)}`)
    .sort();
  return {
    ok: JSON.stringify(actual) === JSON.stringify(expected),
    definition: tKey,
    expected,
    actual,
    declarationSelf,
  };
}

/**
 * The `__all__` string gap: no occurrence of `pkg/__init__.py` may start inside the list on line 1 (the name `__all__` itself, column 0,
 * is allowed). `ok` is "the gap is still there"; a false `ok` means the engine now lists string entries and the gap record must change.
 */
export function evaluateAllStringGap(shards) {
  const s = SHARDS_BY_FILE(shards).get(PY_ALL_STRING_LINE.file);
  if (s === undefined) return { ok: false, inside: [], note: "no shard for the file" };
  const inside = s.occurrences.filter(
    (o) => o.line === PY_ALL_STRING_LINE.line && o.start >= PY_ALL_STRING_LINE.firstStringColumn,
  );
  return { ok: inside.length === 0, inside: inside.map((o) => ({ start: o.start, end: o.end, kind: o.kind })) };
}

/**
 * Worker constructions seen on the Target channel: attach events for `scriptUrl` whose PARENT session is `parentSessionId` (the
 * offscreen document, the only constructor in the extension), counted by distinct target id. `since` is an index into the log.
 */
export function countWorkerConstructions(attachLog, { scriptUrl, parentSessionId, since = 0 }) {
  const ids = new Set();
  for (const a of attachLog.slice(since)) {
    if (a.type === "worker" && a.url === scriptUrl && a.parentSessionId === parentSessionId) ids.add(a.targetId);
  }
  return { count: ids.size, targetIds: [...ids] };
}

/** Attach events for the script from ANY parent: a construction outside the offscreen document would show here and not above. */
export function foreignConstructions(attachLog, { scriptUrl, parentSessionId, since = 0 }) {
  return attachLog
    .slice(since)
    .filter((a) => a.type === "worker" && a.url === scriptUrl && a.parentSessionId !== parentSessionId);
}

/**
 * Verdict of the cancel acknowledgement. `outcome` is the client's own (`acked` / `ack-timeout` / `not-running`), `ackMs` the time from the
 * service worker's `client.cancel` call to the `cancel-ack` message arriving back (null when none arrived). The client reports `acked` only
 * for an ack, but it also resolves `ack-timeout` at 250 ms whether or not an ack follows, so both numbers are kept and both must agree.
 */
export function ackVerdict({ outcome, ackMs }, budgetMs = ACK_BUDGET_MS) {
  if (outcome === "not-running") return "NOT_RUNNING_AT_CANCEL";
  if (ackMs === null || ackMs === undefined) return outcome === "acked" ? "ACKED_NO_TIMESTAMP" : "NO_ACK_SEEN";
  if (outcome !== "acked") return ackMs <= budgetMs ? "ACK_SEEN_BUT_CLIENT_SAID_TIMEOUT" : "OVER_BUDGET";
  return ackMs <= budgetMs ? "WITHIN_BUDGET" : "OVER_BUDGET_THOUGH_CLIENT_ACKED";
}

export const ACK_PASS = new Set(["WITHIN_BUDGET"]);

/** Heap growth between consecutive samples (post-GC where present). Report only: no threshold, no verdict. */
export function growthTable(samples) {
  const rows = [];
  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i].usedBytes;
    const prev = i > 0 ? samples[i - 1].usedBytes : null;
    rows.push({
      label: samples[i].label,
      usedBytes: cur,
      deltaFromPrevious: prev === null || cur === null ? null : cur - prev,
    });
  }
  const first = samples[0]?.usedBytes ?? null;
  const last = samples.at(-1)?.usedBytes ?? null;
  return { rows, totalDelta: first === null || last === null ? null : last - first };
}

/** Network entries of one target: which are not the extension itself or a declared control. Used to scope the worker's own traffic. */
export function undeclaredRequests(entries, isAllowed, controlUrls) {
  return entries.filter((n) => !isAllowed(n) && !controlUrls.has(n.url));
}
