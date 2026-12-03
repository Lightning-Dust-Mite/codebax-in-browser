// Offscreen document lifecycle, service-worker side (CIB-28, ADR-0002 decision 4): at most one document, created for a job and
// closed as soon as the last job leaves ("closed immediately after"), never kept warm. Pure logic over an injectable
// `OffscreenApi`. Every transition is serialised on one promise chain, so concurrent acquire/release/recycle calls cannot create
// two documents or close one under a new job. There is no timer and no polling: when nothing is leased, nothing runs.
// A document that vanished (crash, browser close) is noticed at the next acquire by asking the API, and re-created.

export type Lease = { release(): void };
/** What a port needs from the lifecycle: hold the document for the duration of one job. */
export interface LeaseSource {
  acquire(): Promise<Lease>;
}

export interface OffscreenApi {
  hasDocument(): Promise<boolean>;
  /** Rejects when the document cannot be created (or one already exists). */
  createDocument(options: { url: string; reasons: readonly string[]; justification: string }): Promise<void>;
  closeDocument(): Promise<void>;
}

/** ADR-0002 decision 4: reason WORKERS (the analyzer worker), nothing else. */
export const OFFSCREEN_REASONS = ["WORKERS"] as const;
export const OFFSCREEN_JUSTIFICATION =
  "Runs the local code-analysis worker for the current repository. It makes no network request and is closed when the job ends.";

export interface OffscreenLifecycle extends LeaseSource {
  /** Close the document now and invalidate every lease (a cancelled job did not release in time, or the document crashed). */
  recycle(): Promise<void>;
  /** Number of live leases (diagnostics and tests). */
  readonly active: number;
}

export function createOffscreenLifecycle(opts: { api: OffscreenApi; url: string }): OffscreenLifecycle {
  let tail: Promise<unknown> = Promise.resolve();
  let epoch = 0;
  let leases = 0;
  let waiting = 0; // acquire calls queued or running: a document about to be needed is not closed
  const serial = <T>(step: () => Promise<T>): Promise<T> => {
    const run = tail.then(step, step);
    tail = run.catch(() => undefined);
    return run;
  };

  // A service worker that restarted has no client state, but the offscreen document may have survived it and may still be running an
  // old job. The first acquire of this worker lifetime closes whatever exists (the recycle path) before creating its own document.
  // Runs inside `serial`, so concurrent first acquires see it done once; the flag is set only after a verified close, so a failure
  // is retried by the next acquire instead of silently adopting the orphan.
  let orphanHandled = false;
  async function closeOrphan(): Promise<void> {
    if (orphanHandled) return;
    if (await opts.api.hasDocument()) {
      epoch++;
      leases = 0;
      await closeQuietly();
      if (await opts.api.hasDocument()) throw new Error("orphan offscreen document could not be closed");
    }
    orphanHandled = true;
  }

  async function ensureDocument(): Promise<void> {
    await closeOrphan();
    if (await opts.api.hasDocument()) return;
    try {
      await opts.api.createDocument({
        url: opts.url,
        reasons: OFFSCREEN_REASONS,
        justification: OFFSCREEN_JUSTIFICATION,
      });
    } catch (e) {
      if (!(await opts.api.hasDocument().catch(() => false))) throw e; // someone else created it meanwhile: fine
    }
  }
  async function closeQuietly(): Promise<void> {
    try {
      if (await opts.api.hasDocument()) await opts.api.closeDocument();
    } catch {
      // Already gone or not closable: the next acquire asks the API again.
    }
  }

  return {
    get active() {
      return leases;
    },
    acquire() {
      waiting++;
      return serial(async () => {
        try {
          await ensureDocument();
        } finally {
          waiting--;
        }
        leases++;
        const mine = epoch;
        let released = false;
        const lease: Lease = {
          release() {
            if (released) return;
            released = true;
            if (mine !== epoch) return; // recycled: this lease no longer counts
            leases--;
            if (leases === 0) void serial(async () => (leases === 0 && waiting === 0 ? closeQuietly() : undefined));
          },
        };
        return lease;
      });
    },
    recycle() {
      return serial(async () => {
        epoch++;
        leases = 0;
        await closeQuietly();
      });
    },
  };
}

/** The subset of `chrome.offscreen` and `chrome.runtime.getContexts` used in production. */
export interface ChromeOffscreenLike {
  offscreen: {
    createDocument(o: { url: string; reasons: string[]; justification: string }): Promise<void>;
    closeDocument(): Promise<void>;
  };
  runtime: { getContexts(filter: { contextTypes: string[] }): Promise<unknown[]> };
}

export function chromeOffscreenApi(c: ChromeOffscreenLike): OffscreenApi {
  return {
    hasDocument: async () => (await c.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0,
    createDocument: (o) =>
      c.offscreen.createDocument({ url: o.url, reasons: [...o.reasons], justification: o.justification }),
    closeDocument: () => c.offscreen.closeDocument(),
  };
}
