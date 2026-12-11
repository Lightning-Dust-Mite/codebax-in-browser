// Phase marks of the cancelLoad harness (CIB-26). Tooling only; it imports nothing from the extension (tool-boundaries).
//
// Why this exists: the index-job registry is a closure inside the background entrypoint, so a harness bundle cannot read the job phase
// synchronously in its timer callback. Instead the harness wraps three platform globals INSIDE the service worker (swHarness.ts
// `watchPhases`); each is called by production code in the SAME synchronous run in which the registry changes phase:
//   downloading  registry set by loader `report(downloading)`  -> the snapshot tarball `fetch` (nothing awaited between)
//   extracting   registry set by loader `report(extracting)`   -> `new DecompressionStream("gzip")` inside gunzipBounded (nothing awaited)
//   indexing     registry set by runIndex `control.set(indexing)` -> `crypto.subtle.digest` inside configFingerprint (nothing awaited)
// A timer callback cannot run in the middle of a synchronous run, so at fire time the LAST mark names the phase the registry is in. A fire
// before the first mark (or after a phase change that has no mark, such as a terminal status) is unknown, never in phase. Each wrapper
// stamps a mark and then delegates UNCHANGED. If production code ever awaits between a phase change and its mark, the marks lag the
// registry; the unit test apps/extension/src/sw/phaseMarkers.test.ts pins the ordering against the real registry.

const wallClock = () => performance.timeOrigin + performance.now();

/**
 * The snapshot tarball URL the production fetcher requests (fetcher.ts `codeloadUrl`): `https://codeload.github.com/<owner>/<repo>/tar.gz/<40 hex>`.
 * Only this fetch marks `downloading`; the GitHub API calls and every other fetch of the worker never do.
 */
export function isSnapshotTarballUrl(input) {
  let href;
  if (typeof input === "string") href = input;
  else if (input instanceof URL) href = input.href;
  else if (input !== null && typeof input === "object" && typeof input.url === "string") href = input.url;
  else return false;
  return /^https:\/\/codeload\.github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/tar\.gz\/[0-9a-f]{40}$/.test(href);
}

/**
 * A mark log. `mark(phase)` stamps a sequence number, `performance.now()` and the epoch time (comparable with the other worlds' stamps);
 * `reset()` clears the log (the sequence keeps counting); `current()` is the last mark; `phaseAt(epochMs)` is the phase of the last mark
 * stamped at or before that time (null before the first); `list()` is a copy. Clocks are injectable for tests.
 */
export function createPhaseMarks({ perfNow = () => performance.now(), epochNow = wallClock } = {}) {
  let marks = [];
  let seq = 0;
  return {
    mark(phase) {
      const m = { seq: seq++, phase, perfMs: perfNow(), epochMs: epochNow() };
      marks.push(m);
      return m;
    },
    reset() {
      marks = [];
    },
    current() {
      return marks.at(-1) ?? null;
    },
    phaseAt(epochMs) {
      if (typeof epochMs !== "number" || !Number.isFinite(epochMs)) return null;
      let phase = null;
      for (const m of marks) if (m.epochMs <= epochMs) phase = m.phase;
      return phase;
    },
    list() {
      return marks.map((m) => ({ ...m }));
    },
    counts() {
      const out = {};
      for (const m of marks) out[m.phase] = (out[m.phase] ?? 0) + 1;
      return out;
    },
  };
}
