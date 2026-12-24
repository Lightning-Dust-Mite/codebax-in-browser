// Readiness-marker protocol for a test child that announces "ready" by writing a file (CIB-42 signal test). Pure: every dependency is
// injected, so the delayed-write, partial-write, child-exit, spawn-failure and timeout paths are provable with deterministic fakes and no
// real signals, files, processes or timers.
//
// Why a protocol: a bare "the file exists" check can see the file after it was created but before its content was written, so a
// zero-length or partial read passed the existence check and then failed a later assertion, before the test signalled its child and
// ahead of any cleanup, leaving the interval child running.
//
// Writer side: publish the record atomically (write a temporary file, then rename it onto the marker path) as `<absolute path>\n`.
// Reader side: accept only a complete record, which is exactly one absolute path followed by a newline.

import path from "node:path";

/** Parses marker text. Returns { ok: true, value } for a complete record, else { ok: false, reason } with reason one of
 * not-text | empty | incomplete | malformed | relative. An empty or newline-less text is never complete. */
export function parseMarker(text) {
  if (typeof text !== "string") return { ok: false, reason: "not-text" };
  if (text.length === 0) return { ok: false, reason: "empty" };
  if (!text.endsWith("\n")) return { ok: false, reason: "incomplete" };
  const body = text.slice(0, -1);
  if (body.length === 0 || body.includes("\n") || body.includes("\r") || body.includes("\0"))
    return { ok: false, reason: "malformed" };
  if (!path.isAbsolute(body)) return { ok: false, reason: "relative" };
  return { ok: true, value: body };
}

const monotonicNow = () => globalThis.performance.now();

/**
 * Waits, bounded, for a complete marker. Injected: `read()` returns the marker text, or undefined while the file does not exist (it may
 * throw for any other failure); `childExit()` returns null while the child runs, else a description of its exit or spawn failure;
 * `now()` is a MONOTONIC clock in milliseconds (default performance.now, never the wall clock) and `sleep(ms)` waits.
 * Returns { ok: true, value } or { ok: false, reason, last, exit?, error? } with reason one of
 * timeout | child-exited | read-error | bad-config, and `last` the most recent reason the marker was not usable (absent or a
 * parseMarker reason).
 * Guarantees: the child's exit state is sampled BEFORE each read, so a marker the child wrote just before exiting is still accepted and a
 * child that exited without a complete marker is reported at once; each sleep is clamped to the time left, so the wait never sleeps past
 * the deadline; and a marker is only accepted when the read that returned it also FINISHED at or before the deadline (a read is never
 * started once the clock has passed it, and a read that crosses it returns `last: "late"`), so a late success is a timeout.
 */
export async function awaitMarker({ read, childExit, now = monotonicNow, sleep, timeoutMs = 10_000, pollMs = 25 }) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || !Number.isFinite(pollMs) || pollMs <= 0)
    return { ok: false, reason: "bad-config", last: "absent" };
  const deadline = now() + timeoutMs;
  let last = "absent";
  for (;;) {
    if (now() > deadline) return { ok: false, reason: "timeout", last };
    const exit = childExit();
    let text;
    try {
      text = read();
    } catch (error) {
      return { ok: false, reason: "read-error", last, error: String(error?.message ?? error) };
    }
    // A read that itself ran past the deadline observed nothing in time: a complete marker it returns is late, not a success.
    const late = now() > deadline;
    if (text !== undefined) {
      const parsed = parseMarker(text);
      if (parsed.ok && !late) return { ok: true, value: parsed.value };
      last = parsed.ok ? "late" : parsed.reason;
    } else {
      last = "absent";
    }
    if (exit !== null) return { ok: false, reason: "child-exited", last, exit };
    if (late) return { ok: false, reason: "timeout", last };
    const remaining = deadline - now();
    if (remaining <= 0) return { ok: false, reason: "timeout", last };
    await sleep(Math.min(pollMs, remaining));
  }
}

/**
 * Tracks a spawned child (anything with once/on and an optional stderr stream). An 'error' event (a failed spawn emits it and may never
 * emit 'exit') is recorded as a terminal state instead of being left unhandled. `state()` is null while the child runs, else the first
 * terminal event: { code, signal } for an exit or { error } for a spawn failure; `exited` resolves with that same value once.
 */
export function trackChild(child) {
  let terminal = null;
  let stderr = "";
  let settle;
  const exited = new Promise((resolve) => {
    settle = resolve;
  });
  const finish = (value) => {
    if (terminal !== null) return;
    terminal = value;
    settle(value);
  };
  child.once("exit", (code, signal) => finish({ code, signal }));
  child.once("error", (error) => finish({ error: String(error?.message ?? error) }));
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });
  return { exited, state: () => terminal, stderr: () => stderr };
}

/**
 * Races a promise against a timeout WITHOUT leaving the timer behind: the timer is cleared as soon as the race is decided and is unref'd,
 * so a quick settle never keeps the process alive for the full timeout. Injected `setTimeout` and `clearTimeout` (default the globals).
 * Resolves { timedOut: false, value } or { timedOut: true }; a rejection of the promise propagates.
 */
export async function raceWithTimeout(promise, ms, timers = { setTimeout, clearTimeout }) {
  let handle;
  const timeout = new Promise((resolve) => {
    handle = timers.setTimeout(() => resolve({ timedOut: true }), ms);
    handle?.unref?.();
  });
  try {
    return await Promise.race([Promise.resolve(promise).then((value) => ({ timedOut: false, value })), timeout]);
  } finally {
    timers.clearTimeout(handle);
  }
}

/** Longest a signal-test child lives on its own. The test waits at most about 20 s, so this leaves a wide margin and still bounds an
 * orphan: a child whose parent failed or died before signalling it removes its own temp dir and exits with code 99 by itself. */
export const CHILD_MAX_LIFE_MS = 120_000;

/**
 * Source text of the signal-test child. It installs the signal handlers first, creates and tracks its temp dir, publishes readiness
 * atomically (a temporary file renamed onto the marker, content `<bundle>\n`), then keeps the process alive with a bounded life: after
 * `maxLifeMs` it cleans up and exits with code 99, so no failure of the parent can leave it running without bound. `lib` and `marker` must
 * be absolute paths and `maxLifeMs` an integer from 1000 to 600000, otherwise a RangeError is thrown (nothing is generated).
 */
export function fixtureSource({ lib, marker, maxLifeMs = CHILD_MAX_LIFE_MS }) {
  for (const [name, value] of [
    ["lib", lib],
    ["marker", marker],
  ])
    if (typeof value !== "string" || !path.isAbsolute(value) || /[\0\n\r]/.test(value))
      throw new RangeError(`fixtureSource: ${name} must be an absolute path without control characters`);
  if (!Number.isInteger(maxLifeMs) || maxLifeMs < 1000 || maxLifeMs > 600_000)
    throw new RangeError("fixtureSource: maxLifeMs must be an integer from 1000 to 600000");
  return `import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanupTracked, installSignalHandlers } from ${JSON.stringify(lib)};
const dirs = new Set();
const cleanup = () => cleanupTracked({ children: new Set(), profiles: dirs, rm: (p) => rmSync(p, { recursive: true, force: true }) });
installSignalHandlers({ proc: process, cleanup });
const bundle = mkdtempSync(path.join(tmpdir(), "cbx-kill-bundle-"));
dirs.add(bundle);
writeFileSync(${JSON.stringify(`${marker}.tmp`)}, bundle + "\\n");
renameSync(${JSON.stringify(`${marker}.tmp`)}, ${JSON.stringify(marker)});
setInterval(() => {}, 1000);
setTimeout(() => {
  cleanup();
  process.exit(99);
}, ${maxLifeMs});
`;
}

/**
 * Runs `body` and, however it ends (a thrown assertion, a readiness timeout, a partial marker, an early child exit), makes sure the
 * test's own child is not left running: when the tracked child has not terminated, it is sent SIGKILL. A failing kill never replaces the
 * original outcome. Returns what `body` returns; a rejection of `body` propagates after the guard ran.
 */
export async function withBoundedChild(child, tracked, body) {
  try {
    return await body();
  } finally {
    if (tracked.state() === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // the child may already be gone; the original outcome of the body is what matters
      }
    }
  }
}
