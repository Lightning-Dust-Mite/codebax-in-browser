// Offscreen side of the analyzer protocol (CIB-27). Analyzer zone: it may use the analyzer but never the network layer, so snapshot
// bytes arrive by message (or by a `resolveRef` port) and the compiler's lib files come from `getLibFiles`. Not wired into
// entrypoints/offscreen/main.ts yet: bundling the compiler waits for the lazy lib-delivery decision (ADR-0009). Requests are
// accepted only from the extension's own service worker, validated strictly, and each id is used at most once.

import {
  type AnalyzeRequestMsg,
  type AnalyzerPort,
  type FileEntry,
  type MessageSender,
  parseSwToOffscreen,
  peekId,
  senderIsServiceWorker,
  type WireVerdict,
  wrap,
} from "../../analyzer/protocol";
import { type PyAnalyzer, toWirePyVerdict } from "../py/wirePyVerdict";
import { type AnalyzeRequest, type AnalyzeVerdict, analyzeYielding, TS_LANGUAGES } from "./analyzerHost";
import type { LibFiles, SnapshotBytes } from "./host";

export type HandlerOptions = {
  port: AnalyzerPort;
  runtimeId: string;
  /** URL of the service worker script: the only accepted sender. */
  swUrl: string;
  /**
   * Compiler lib files, or null while they are not available (answered `libs-unavailable`, never an empty result). May return a
   * promise so the entry can decode the libs on the first TypeScript request instead of at start-up (ADR-0018 gap G5, CIB-121);
   * a rejected promise is the same as null. Never called for a Python request.
   */
  getLibFiles: () => LibFiles | null | Promise<LibFiles | null>;
  /** Resolve a `ref` file payload to bytes; null when the reference is unknown. */
  resolveRef: (ref: string) => SnapshotBytes | null;
  /**
   * The TypeScript analyzer. A synchronous one (tests) is finished inside the message turn; a promise-returning one is awaited.
   * Default: `analyzeYielding`, which hands the event loop back every few milliseconds so a `cancel` is handled mid-build.
   */
  analyze?: (request: AnalyzeRequest) => AnalyzeVerdict | Promise<AnalyzeVerdict>;
  /** Python analyzer (CIB-29), injected so this module never creates a worker. Without it a `python` request is `unsupported-language`. */
  python?: Pick<PyAnalyzer, "analyze" | "cancel">;
  /** Run the job off the message turn so a cancel that is already queued is seen first. Default: macrotask. */
  schedule?: (run: () => void) => void;
  onReject?: (reason: string) => void;
  /** Millisecond clock for the progress throttle; tests inject one. Default `Date.now`. */
  now?: () => number;
};

export const SEEN_MEMORY = 1024;
/** Counted progress goes out at most this often (the first and the last count always do). No timer: it is checked per file. */
export const PROGRESS_MIN_INTERVAL_MS = 100;

/** `cancelPy` is set once a Python job is in flight; it terminates that job's worker. */
type JobState = { cancelled: boolean; cancelPy?: () => void };

export function toWireVerdict(v: Exclude<AnalyzeVerdict, { status: "cancelled" }>): WireVerdict {
  if (v.status === "unavailable") return { status: "unavailable", reason: v.reason };
  const shards: FileEntry[] = [...v.shards].map(([path, bytes]) => ({ path, bytes }));
  const coverage = { indexed: v.coverage.files.indexed, skipped: v.coverage.files.skipped };
  const refs =
    v.status === "complete" && v.refs !== undefined
      ? { refs: [...v.refs].map(([path, bytes]) => ({ path, bytes })) }
      : {};
  const refCoverage = v.status === "complete" && v.refCoverage !== undefined ? { refCoverage: v.refCoverage } : {};
  return v.status === "complete"
    ? { status: "complete", shards, ...refs, ...refCoverage, coverage }
    : { status: "partial", reasons: v.reasons, shards, coverage, ...(v.tierA === true ? { serving: 1 } : {}) };
}

export function startOffscreenHandler(opts: HandlerOptions): () => void {
  const run = opts.analyze ?? analyzeYielding;
  const now = opts.now ?? Date.now;
  const schedule = opts.schedule ?? ((fn: () => void): void => void setTimeout(fn, 0));
  const active = new Map<string, JobState>();
  // TypeScript jobs are serialised here (CIB-154): the analyzer yields, so without this a second analyze could start while the first is
  // suspended and both would hold their snapshot and compiler state. The service-worker client allows one job in flight, but a
  // forced release or a timed-out cancel can let a new one arrive while the old one still runs, so the handler does not rely on it.
  let tsRunning = false;
  const tsWaiting = new Map<string, () => void>();
  // TypeScript jobs waiting for the lib decode (lazy `getLibFiles`): a cancel acknowledges them at once, they never run.
  const libsWaiting = new Set<string>();
  const seen = new Set<string>();
  const send = (m: Parameters<typeof wrap>[0]): void => {
    try {
      opts.port.send(wrap(m)).catch(() => undefined);
    } catch {
      // A port that throws synchronously must not crash the handler; the client's timeout / forceRelease covers the lost reply.
    }
  };

  function remember(id: string): void {
    seen.add(id);
    if (seen.size > SEEN_MEMORY) seen.delete(seen.values().next().value as string);
  }

  function execute(req: AnalyzeRequestMsg, state: JobState): void {
    const finish = (m: Parameters<typeof wrap>[0]): void => {
      active.delete(req.id);
      send(m);
    };
    if (state.cancelled) {
      finish({ type: "cancel-ack", id: req.id });
      return;
    }
    const files =
      req.files.kind === "bytes"
        ? new Map(req.files.entries.map((e) => [e.path, e.bytes]))
        : opts.resolveRef(req.files.ref);
    if (files === null) {
      finish({ type: "result", id: req.id, verdict: { status: "unavailable", reason: "files-unavailable" } });
      return;
    }
    const python = req.language === "python" ? opts.python : undefined;
    if (python !== undefined) {
      executePython(req, state, python, files, finish);
      return;
    }
    if (!TS_LANGUAGES.has(req.language)) {
      // No provider serves this language: answer before any compiler asset is requested (zero initialization).
      finish({ type: "result", id: req.id, verdict: { status: "unavailable", reason: "unsupported-language" } });
      return;
    }
    const got = opts.getLibFiles();
    if (got instanceof Promise) {
      libsWaiting.add(req.id);
      const resume = (libFiles: LibFiles | null): void => {
        if (!libsWaiting.delete(req.id)) return; // cancelled while the libs were being decoded
        queueTs(req, state, files, libFiles, finish);
      };
      got.then(resume, () => resume(null));
      return;
    }
    queueTs(req, state, files, got, finish);
  }

  function queueTs(
    req: AnalyzeRequestMsg,
    state: JobState,
    files: SnapshotBytes,
    libFiles: LibFiles | null,
    finish: (m: Parameters<typeof wrap>[0]) => void,
  ): void {
    if (libFiles === null) {
      finish({ type: "result", id: req.id, verdict: { status: "unavailable", reason: "libs-unavailable" } });
      return;
    }
    const startTs = (): void => {
      send({ type: "progress", id: req.id, phase: "indexing" });
      runTs(req, state, files, libFiles, finish);
    };
    if (tsRunning) {
      tsWaiting.set(req.id, startTs);
      return;
    }
    tsRunning = true;
    startTs();
  }

  function releaseTs(): void {
    tsRunning = false;
    const next = tsWaiting.entries().next();
    if (next.done) return;
    tsWaiting.delete(next.value[0]);
    tsRunning = true;
    next.value[1]();
  }

  function runTs(
    req: AnalyzeRequestMsg,
    state: JobState,
    files: SnapshotBytes,
    libFiles: LibFiles,
    finishJob: (m: Parameters<typeof wrap>[0]) => void,
  ): void {
    let ended = false;
    const finish = (m: Parameters<typeof wrap>[0]): void => {
      if (ended) return; // one terminal message and one release per job, whatever path reaches here first
      ended = true;
      finishJob(m);
      releaseTs();
    };
    let lastSent: number | undefined;
    const onProgress = (done: number, total: number): void => {
      if (state.cancelled) return;
      const t = now();
      if (lastSent !== undefined && done < total && t - lastSent < PROGRESS_MIN_INTERVAL_MS) return;
      lastSent = t;
      send({ type: "progress", id: req.id, phase: "indexing", done, total });
    };
    const settle = (verdict: AnalyzeVerdict): void => {
      if (verdict.status === "cancelled" || state.cancelled) {
        finish({ type: "cancel-ack", id: req.id });
        return;
      }
      try {
        finish({ type: "result", id: req.id, verdict: toWireVerdict(verdict) });
      } catch {
        finish({ type: "error", id: req.id, code: "internal" });
      }
    };
    try {
      const verdict = run({
        onProgress,
        language: req.language,
        files,
        inputComplete: req.inputComplete,
        libFiles,
        cancel: { isCancellationRequested: () => state.cancelled },
      });
      if (verdict instanceof Promise)
        // never an unhandled rejection: a rejection, or a throw inside `settle`, is the same internal error as the synchronous path
        verdict.then(settle).catch(() => finish({ type: "error", id: req.id, code: "internal" }));
      else settle(verdict);
    } catch {
      finish({ type: "error", id: req.id, code: "internal" });
    }
  }

  // Runs before `getLibFiles()`: Python needs no TS libs. The analyzer promise settles after the runner's synchronous cancel, so the
  // cancel-ack goes out a microtask later. Exactly one terminal message by construction: either `analyze` throws (error, return) or its promise settles once.
  function executePython(
    req: AnalyzeRequestMsg,
    state: JobState,
    python: Pick<PyAnalyzer, "analyze" | "cancel">,
    files: SnapshotBytes,
    finish: (m: Parameters<typeof wrap>[0]) => void,
  ): void {
    send({ type: "progress", id: req.id, phase: "indexing" });
    state.cancelPy = () => void python.cancel(req.id);
    let pending: ReturnType<PyAnalyzer["analyze"]>;
    try {
      pending = python.analyze(req.id, { files, inputComplete: req.inputComplete });
    } catch {
      finish({ type: "error", id: req.id, code: "internal" });
      return;
    }
    pending.then(
      (verdict) => {
        if (verdict.status === "cancelled" || state.cancelled) {
          finish({ type: "cancel-ack", id: req.id });
          return;
        }
        try {
          finish({ type: "result", id: req.id, verdict: toWirePyVerdict(verdict) });
        } catch {
          finish({ type: "error", id: req.id, code: "internal" });
        }
      },
      () => finish({ type: "error", id: req.id, code: "internal" }),
    );
  }

  function onMessage(message: unknown, sender: MessageSender): void {
    if (!senderIsServiceWorker(sender, opts.runtimeId, opts.swUrl)) {
      opts.onReject?.("sender");
      return;
    }
    const parsed = parseSwToOffscreen(message);
    if (!parsed.ok) {
      const id = peekId(message);
      // Answer a malformed request only when its id is unused: an error for a live id would kill the legitimate job.
      if (id !== null && !active.has(id) && !seen.has(id)) {
        remember(id);
        send({ type: "error", id, code: "bad-request" });
      }
      opts.onReject?.(parsed.reason);
      return;
    }
    const msg = parsed.value;
    if (msg.type === "cancel") {
      const state = active.get(msg.id);
      if (state === undefined) {
        opts.onReject?.("cancel-unknown");
        return;
      }
      state.cancelled = true;
      if (tsWaiting.delete(msg.id) || libsWaiting.delete(msg.id)) {
        // queued behind another TypeScript job, or waiting for the lib decode: acknowledge now, it never runs
        active.delete(msg.id);
        send({ type: "cancel-ack", id: msg.id });
        return;
      }
      try {
        state.cancelPy?.();
      } catch {
        // `cancelled` is already set, so the settled job still answers cancel-ack; a throwing cancel must not escape the listener.
      }
      return;
    }
    if (active.has(msg.id) || seen.has(msg.id)) {
      opts.onReject?.("id-reuse");
      return;
    }
    remember(msg.id);
    const state = { cancelled: false };
    active.set(msg.id, state);
    send({ type: "progress", id: msg.id, phase: "queued" });
    schedule(() => execute(msg, state));
  }

  return opts.port.subscribe(onMessage);
}
