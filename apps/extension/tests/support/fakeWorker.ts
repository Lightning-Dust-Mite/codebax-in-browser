// Test double for a dedicated Worker and its global scope, linked the way the browser links them: `worker.postMessage` reaches the
// scope's message listeners and `scope.postMessage` reaches the worker's, each as a structured clone delivered asynchronously.

import type { HostWorker } from "../../src/analyzer/workerLifecycle";
import type { WorkerScopeLike } from "../../src/analyzer/workerScopePort";

type Listener = (event: { data?: unknown }) => void;

export type FakeWorker = HostWorker & {
  readonly scope: WorkerScopeLike;
  terminated: boolean;
  /** Messages the event page posted, in order (clones). */
  readonly posted: unknown[];
  /** Fire an `error` or `messageerror` event on the worker object, as an uncaught worker error would. */
  fail(type: "error" | "messageerror"): void;
  /** Deliver a message to the worker object as if the scope had posted it (bypasses the scope port). */
  emit(data: unknown): void;
};

export function fakeWorker(): FakeWorker {
  const toPage = new Map<string, Set<Listener>>();
  const toScope = new Set<Listener>();
  const posted: unknown[] = [];
  const on = (type: string): Set<Listener> => {
    const known = toPage.get(type);
    if (known !== undefined) return known;
    const set = new Set<Listener>();
    toPage.set(type, set);
    return set;
  };
  const fire = (set: Iterable<Listener>, data: unknown): void => {
    for (const l of [...set]) l({ data });
  };
  const w: FakeWorker = {
    terminated: false,
    posted,
    postMessage(message) {
      if (w.terminated) return; // a terminated Worker drops messages silently, as the browser does
      const clone = structuredClone(message);
      posted.push(clone);
      queueMicrotask(() => {
        if (!w.terminated) fire(toScope, clone);
      });
    },
    terminate() {
      w.terminated = true;
    },
    addEventListener(type, listener) {
      on(type).add(listener);
    },
    fail(type) {
      fire(on(type), undefined);
    },
    emit(data) {
      fire(on("message"), data);
    },
    scope: {
      postMessage(message) {
        if (w.terminated) return;
        const clone = structuredClone(message);
        queueMicrotask(() => {
          if (!w.terminated) fire(on("message"), clone);
        });
      },
      addEventListener(_type, listener) {
        toScope.add(listener);
      },
      removeEventListener(_type, listener) {
        toScope.delete(listener);
      },
    },
  };
  return w;
}

/** A fake keep-alive with a manual clock: `tick()` runs the interval callback as the timer would. */
export function fakeKeepAlive() {
  const state = {
    pings: 0,
    timers: new Map<number, { run: () => void; ms: number }>(),
    started: 0,
    cleared: 0,
  };
  let next = 1;
  return {
    state,
    keepAlive: {
      ping: () => {
        state.pings++;
        return Promise.resolve({ os: "mac" });
      },
      setInterval: (run: () => void, ms: number) => {
        const h = next++;
        state.started++;
        state.timers.set(h, { run, ms });
        return h;
      },
      clearInterval: (h: unknown) => {
        state.cleared++;
        state.timers.delete(h as number);
      },
    },
    tick() {
      for (const t of [...state.timers.values()]) t.run();
    },
  };
}
