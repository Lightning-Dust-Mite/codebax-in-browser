// Abort stamps and the scheduler probe of the cancelLoad harness (CIB-26 split measurement). Tooling only; it imports nothing from the extension
// (tool-boundaries). Data only: nothing here judges a run (`judgeRun` and BUDGET_MS use `dueToAckMs` alone).
//
// Why: the cancel-to-ACK time (`dueToAckMs`) is one number. To tell "the cancel message waited to reach the busy worker" from "the job took
// long to unwind", the worker stamps (worker clock) when the cancel is HANDLED: the first `AbortController.abort()` call after the harness
// timer fired. swHarness.ts wraps `AbortController.prototype.abort` (delegating unchanged: same this, same arguments, same result) and
// reports each call to a log made here.
//
// Heuristic (NOT_VERIFIED): the worker has many AbortControllers (fetch timeouts, the client's, the loader's). Only calls made while the log is
// LISTENING count, and it listens only from the harness timer's fire until the next `arm`: an abort before the fire is never stamped. A call
// after the fire is assumed to be the cancel's own (the first one = the cancel being handled, the second distinct one = the unwind). Nothing
// proves the stamped controller belongs to the active job: an unrelated controller aborted between the fire and the job's own abort would be
// taken for it. Repeated aborts of an already-stamped controller are ignored, as is the static `AbortSignal.abort()` (not wrapped).

/** At most this many distinct controllers are stamped per run (a runaway worker cannot grow the log without bound). */
export const MAX_ABORT_STAMPS = 8;

const wallClock = () => performance.timeOrigin + performance.now();

/**
 * A per-run log of abort stamps. `arm()` clears it and stops listening (called when the harness timer is armed: earlier aborts, and aborts
 * before the fire, never count); `listen()` starts listening (called in the timer callback, at the fire); `onAbort(controller)` stamps the
 * first abort of each distinct controller while listening; `list()` is a copy of the epoch-millisecond stamps in call order.
 */
export function createAbortStamps({ epochNow = wallClock } = {}) {
  let stamps = [];
  let seen = new WeakSet();
  let listening = false;
  let errors = 0;
  return {
    arm() {
      errors = 0;
      stamps = [];
      seen = new WeakSet();
      listening = false;
    },
    listen() {
      listening = true;
    },
    onAbort(controller) {
      if (!listening || stamps.length >= MAX_ABORT_STAMPS) return;
      if (controller !== null && typeof controller === "object") {
        if (seen.has(controller)) return;
        seen.add(controller);
      }
      stamps.push(epochNow());
    },
    list() {
      return [...stamps];
    },
    /** A stamp attempt that threw (swallowed by the wrapper); data only. */
    noteError() {
      errors++;
    },
    errorCount() {
      return errors;
    },
  };
}

const WRAPPED = Symbol.for("cbx.abortStamps.wrapped");

/**
 * Install the stamping wrapper on `proto.abort` (AbortController.prototype in the worker) once. The wrapper stamps `this`, then delegates
 * UNCHANGED: same `this`, same arguments, same result or throw. A stamp that throws is swallowed and counted (`stamps.noteError()`), never
 * rethrown, so no fault of the harness can alter abort behaviour. Returns `{ installed }`; false when `proto.abort` is already the wrapper
 * (never double-wrapped, even from a second harness instance).
 */
export function wrapAbort(proto, stamps) {
  const real = proto.abort;
  if (typeof real !== "function") throw new Error("proto.abort is not a function");
  if (real[WRAPPED] === true) return { installed: false };
  const wrapped = function (...args) {
    try {
      stamps.onAbort(this);
    } catch {
      try {
        stamps.noteError();
      } catch {
        // the error counter itself must never alter abort behaviour either
      }
    }
    return Reflect.apply(real, this, args);
  };
  Object.defineProperty(wrapped, WRAPPED, { value: true });
  proto.abort = wrapped;
  return { installed: true };
}

/**
 * What the global `scheduler` offers in this realm: `typeof` of the global itself, of `scheduler.postTask` and of `scheduler.yield`
 * (undefined when there is no scheduler). Takes the global object so it can be tested; never throws.
 */
export function schedulerProbe(g) {
  const s = g?.scheduler;
  return { scheduler: typeof s, postTask: typeof s?.postTask, yield: typeof s?.yield };
}
