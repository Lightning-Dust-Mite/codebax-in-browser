// Evaluated INSIDE the extension's real service worker by the hosted Chrome harness (run.mjs). It composes the production service-worker
// analyzer modules of this checkout exactly as apps/extension/src/analyzer/swWiring.ts does (lifecycle -> port -> client -> analysis),
// except that the lifecycle is kept in a variable so the harness can hold the offscreen document open for its CSP controls and memory
// samples. Nothing here is mocked: chrome.offscreen, chrome.runtime messaging, the offscreen handler, the TypeScript compiler and the
// IndexedDB shard store are the real ones. Bundled by bundle.mjs into one IIFE; never part of the shipped extension.

import { configFingerprint, languageOfPath, snapshotKeyFor } from "../../apps/extension/src/analyzer/analysisKey";
import { type ClientVerdict, createAnalyzerClient } from "../../apps/extension/src/analyzer/client";
import {
  type ChromeOffscreenLike,
  chromeOffscreenApi,
  createOffscreenLifecycle,
  type Lease,
} from "../../apps/extension/src/analyzer/offscreenLifecycle";
import type { RuntimeLike } from "../../apps/extension/src/analyzer/runtimePort";
import { createAnalysis, payloadOf } from "../../apps/extension/src/analyzer/swAnalysis";
import { createSwPort, offscreenUrlOf } from "../../apps/extension/src/analyzer/swPort";
import type { SnapshotKey } from "../../apps/extension/src/snapshot";
import { extractSnapshot } from "../../apps/extension/src/snapshot/extract";
import { makeSnapshotIdentity } from "../../apps/extension/src/snapshot/identity";
import { openShardStore } from "../../apps/extension/src/store/shardStore";
import { createAbortStamps, schedulerProbe } from "./abortStamps.mjs";
import { ky } from "./kyFixture.mjs";
import { createPhaseMarks, isSnapshotTarballUrl } from "./phaseMarks.mjs";

declare const chrome: unknown;

type Input = {
  files: Record<string, string>;
  identity: { repoId: number; owner: string; repo: string; sha: string };
};

const runtime = (chrome as { runtime: unknown }).runtime as RuntimeLike;
const offscreenUrl = offscreenUrlOf(runtime);
const lifecycle = createOffscreenLifecycle({
  api: chromeOffscreenApi(chrome as ChromeOffscreenLike),
  url: offscreenUrl,
});
// The only change to the production wiring below: a counter on `forceRelease`, so the Python cancel check can report whether the client had
// to force the offscreen document down (it does that only when a cancelled job did not release in time).
let forceReleases = 0;
const client = createAnalyzerClient({
  port: createSwPort({ runtime, offscreen: lifecycle }),
  runtimeId: runtime.id,
  offscreenUrl,
  forceRelease: () => {
    forceReleases++;
    void lifecycle.recycle();
  },
});
const analyze = createAnalysis({ client: () => client, openStore: () => openShardStore() });

let held: Lease | null = null;

// Timestamps of every analyzer message the offscreen document sends back (the harness's own listener beside the production port's): the
// cancel-ack latency is measured from the `client.cancel` call to the ack's arrival here, on one clock (this worker's performance.now()).
type TapEntry = { t: number; channel: unknown; type: unknown; kind: unknown };
const tap: TapEntry[] = [];
(
  runtime as unknown as { onMessage: { addListener(fn: (m: unknown, sender: { url?: string }) => void): void } }
).onMessage.addListener((message, sender) => {
  if (sender.url !== offscreenUrl || typeof message !== "object" || message === null) return;
  const m = message as { channel?: unknown; type?: unknown; kind?: unknown; body?: { type?: unknown } };
  tap.push({ t: performance.now(), channel: m.channel, type: m.type ?? m.body?.type, kind: m.kind });
});

type ChromeTabs = {
  query(q: object): Promise<{ id: number }[]>;
  sendMessage(id: number, m: unknown): Promise<unknown>;
};
const epochMs = (): number => performance.timeOrigin + performance.now();
const phaseMarks = createPhaseMarks();
const abortStamps = createAbortStamps();
const fires: {
  dueAt: number;
  firedAt: number;
  firedPerfMs: number;
  offscreenCreatesAtFire: number;
  /** The phase of the last mark at the fire (read synchronously in the timer callback). */
  phaseAtFire: string | null;
  /** The phase of the last mark stamped at or before `dueAt`: the phase the cancel was INTENDED for (a starved worker fires late). */
  phaseAtDue: string | null;
  phaseSource: "worker-at-fire";
  marks: { seq: number; phase: string; perfMs: number; epochMs: number }[];
  markCounts: Record<string, number>;
  /** What the production status handler answered AFTER the fire (data only; a blocked worker answers the later phase). */
  roundtripPhase: string | null;
  sentAt: number;
  /** `typeof` of the global `scheduler`, `scheduler.postTask` and `scheduler.yield` in this worker (data only). */
  schedulerProbe: { scheduler: string; postTask: string; yield: string };
}[] = [];
let offscreenWatched = false;
let phasesWatched = false;
let abortsWatched = false;
let offscreenCreates = 0;

let pyJob: { key: SnapshotKey; pending: Promise<ClientVerdict> } | null = null;
let jobSettled = false;
let ingested: { files: Map<string, Uint8Array>; complete: boolean } | null = null;

const enc = new TextEncoder();
function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** Every manifest record exactly as stored, read through a plain IndexedDB connection (not through the store's validators). */
function rawManifests(): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("codebax-shards");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const all = db.transaction("manifests").objectStore("manifests").getAll();
      all.onsuccess = () => {
        db.close();
        resolve(all.result as Record<string, unknown>[]);
      };
      all.onerror = () => {
        db.close();
        reject(all.error);
      };
    };
  });
}

const harness = {
  extensionId: runtime.id,
  offscreenUrl,
  /** Create the offscreen document through the production lifecycle (chrome.offscreen.createDocument) and keep it. */
  async hold(): Promise<{ created: true }> {
    held = await lifecycle.acquire();
    return { created: true };
  },
  /** Let the document close (the lifecycle closes it when the last lease leaves). */
  release(): { released: boolean } {
    const had = held !== null;
    held?.release();
    held = null;
    return { released: had };
  },
  async contexts(): Promise<number> {
    const c = chrome as ChromeOffscreenLike;
    return (await c.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length;
  },
  async analyze(input: Input) {
    const identity = makeSnapshotIdentity(input.identity);
    if (identity === null) throw new Error("fixture identity rejected");
    const files = new Map(Object.entries(input.files).map(([p, t]): [string, Uint8Array] => [p, enc.encode(t)]));
    const language = languageOfPath("src/main.ts");
    if (language === null) throw new Error("no language");
    const reply = await analyze({ identity, language, files, coverage: { complete: true } });
    const key = snapshotKeyFor(identity, await configFingerprint(files, language), language);
    const store = await openShardStore();
    const shards: Record<string, string> = {};
    try {
      const entries = await store.list();
      for (const path of Object.keys(input.files).filter((p) => p.endsWith(".ts"))) {
        const got = await store.getShard(key, path);
        if (got.ok) shards[path] = b64(got.bytes);
      }
      // Informational: which reference (CBXR) shards and coverage record the snapshot holds. Usages answer "unknown" without them.
      const refs: Record<string, boolean> = {};
      for (const path of Object.keys(input.files).filter((p) => p.endsWith(".ts"))) {
        refs[`/r/${path}`] = (await store.getShard(key, `/r/${path}`)).ok;
      }
      refs["/c/refs"] = (await store.getShard(key, "/c/refs")).ok;
      return { reply, shards, storeEntries: entries.length, refs };
    } finally {
      store.close();
    }
  },
  /**
   * Index time of the ky-like fixture (tests/support/tierAFixtures.ts `ky`: a package `extends`, `./x.js` imports, an `export *` barrel,
   * member accesses) through the production path, `runs` times with a distinct commit each (no cache hit), after one discarded warm-up
   * (the first analysis pays for creating the offscreen document). `complete: true` runs the per-hop eligibility pass; `complete: false`
   * makes the input incomplete, so the build gate is closed and the pass is skipped for every file (the same fold otherwise). Wall time of
   * the whole analysis in this worker, offscreen round trip included.
   */
  async timeIndex(input: { identity: Input["identity"]; runs: number }) {
    const language = languageOfPath("src/main.ts");
    if (language === null) throw new Error("no language");
    const files = new Map(Object.entries(ky).map(([p, t]): [string, Uint8Array] => [p, enc.encode(t)]));
    const one = async (complete: boolean, n: number): Promise<number> => {
      const sha = `${(n + (complete ? 0x1000 : 0x2000)).toString(16).padStart(8, "0")}${input.identity.sha.slice(8)}`;
      const identity = makeSnapshotIdentity({ ...input.identity, sha });
      if (identity === null) throw new Error("identity rejected");
      const t0 = performance.now();
      await analyze({ identity, language, files, coverage: { complete } });
      return performance.now() - t0;
    };
    await one(true, 0xfff); // warm-up, discarded
    const withPass: number[] = [];
    const withoutPass: number[] = [];
    for (let n = 0; n < input.runs; n++) {
      withoutPass.push(await one(false, n));
      withPass.push(await one(true, n));
    }
    return { withPass, withoutPass };
  },
  /**
   * CIB-143 timing: run a REAL gzipped commit tarball through the production verified extractor (`extractSnapshot`, the loader's own step
   * after the download), keep the files and report what was kept. The download itself is not in this path (the driver fetched the tarball).
   */
  async ingestTarball(input: { gzB64: string; identity: Input["identity"] }) {
    const identity = makeSnapshotIdentity(input.identity);
    if (identity === null) throw new Error("identity rejected");
    const bin = atob(input.gzB64);
    const gz = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) gz[i] = bin.charCodeAt(i);
    const t0 = performance.now();
    const out = await extractSnapshot(gz, identity, {});
    const extractMs = performance.now() - t0;
    if (out.status !== "complete" && out.status !== "partial") throw new Error(`extract ${out.status}`);
    ingested = { files: out.files, complete: out.status === "complete" };
    return {
      status: out.status,
      extractMs,
      files: out.files.size,
      bytes: [...out.files.values()].reduce((a, b) => a + b.length, 0),
      tsFiles: [...out.files.keys()].filter((p) => /\.(ts|tsx|mts|cts)$/.test(p)).length,
    };
  },
  /**
   * Index time of the ingested tarball, `runs` times interleaved without/with the eligibility pass, each with a distinct commit (no cache
   * hit) after one discarded warm-up. `complete: false` closes the build gate from the start, so the per-hop pass never runs (the same
   * fold otherwise). Wall time of the whole analysis in this worker, offscreen round trip and store write included.
   */
  async timeIngested(input: { identity: Input["identity"]; runs: number }) {
    if (ingested === null) throw new Error("nothing ingested");
    const files = ingested.files;
    const language = languageOfPath("src/main.ts");
    if (language === null) throw new Error("no language");
    const replies: Record<string, unknown> = {};
    const statuses: { leg: string; n: number; status: string }[] = [];
    // One analysis, bounded at 60 s: a lost or stuck job is recorded as a timeout instead of holding the whole measurement.
    const one = async (complete: boolean, n: number): Promise<number | null> => {
      const sha = `${(n + (complete ? 0x1000 : 0x2000)).toString(16).padStart(8, "0")}${input.identity.sha.slice(8)}`;
      const identity = makeSnapshotIdentity({ ...input.identity, sha });
      if (identity === null) throw new Error("identity rejected");
      const t0 = performance.now();
      const reply = await Promise.race([
        analyze({ identity, language, files, coverage: { complete } }),
        new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 60_000)),
      ]);
      const ms = performance.now() - t0;
      statuses.push({ leg: complete ? "with" : "without", n, status: reply === "timeout" ? "timeout" : reply.status });
      if (reply === "timeout") return null;
      replies[complete ? "with" : "without"] = reply;
      return reply.status === "partial" || reply.status === "complete" ? ms : null;
    };
    await one(true, 0xfff);
    const withPass: number[] = [];
    const withoutPass: number[] = [];
    for (let n = 0; n < input.runs; n++) {
      const a = await one(false, n);
      if (a !== null) withoutPass.push(a);
      const b = await one(true, n);
      if (b !== null) withPass.push(b);
    }
    return { withPass, withoutPass, replies, statuses };
  },
  /** Analyse the ingested files under `identity` (the real commit) and return the stored TS shards (base64) for the driver to decode. */
  async analyzeIngested(input: { identity: Input["identity"]; complete: boolean }) {
    if (ingested === null) throw new Error("nothing ingested");
    const identity = makeSnapshotIdentity(input.identity);
    if (identity === null) throw new Error("identity rejected");
    const language = languageOfPath("src/main.ts");
    if (language === null) throw new Error("no language");
    const t0 = performance.now();
    const reply = await analyze({ identity, language, files: ingested.files, coverage: { complete: input.complete } });
    const ms = performance.now() - t0;
    const key = snapshotKeyFor(identity, await configFingerprint(ingested.files, language), language);
    const store = await openShardStore();
    const shards: Record<string, string> = {};
    try {
      const entries = await store.list({ includePartial: true });
      const mine = entries.find((e) => e.key.sha === identity.sha);
      for (const path of ingested.files.keys()) {
        if (!/\.(ts|tsx|mts|cts)$/.test(path)) continue;
        const got = await store.getShard(key, path, { acceptPartial: true });
        if (got.ok) shards[path] = b64(got.bytes);
      }
      return {
        reply,
        ms,
        entry:
          mine === undefined
            ? null
            : {
                completeness: mine.completeness,
                serving: mine.serving ?? null,
                shardCount: mine.shardCount,
                bytes: mine.bytes,
              },
        shards,
      };
    } finally {
      store.close();
    }
  },
  /** The stored (possibly partial) entry for a commit and its TS shards (base64), read as an opted-in reader; the paths come from the ingested tarball of the same commit. */
  async readEntry(input: { sha: string }) {
    const store = await openShardStore();
    try {
      const entries = await store.list({ includePartial: true });
      const mine = entries.filter((e) => e.key.sha === input.sha);
      if (mine.length !== 1 || mine[0] === undefined)
        return { entries: mine.length, shards: {} as Record<string, string> };
      const e = mine[0];
      const shards: Record<string, string> = {};
      const paths = ingested === null ? [] : [...ingested.files.keys()];
      for (const path of paths) {
        if (!/\.(ts|tsx|mts|cts)$/.test(path)) continue;
        const got = await store.getShard(e.key, path, { acceptPartial: true });
        if (got.ok) shards[path] = b64(got.bytes);
      }
      return {
        entries: 1,
        entry: { completeness: e.completeness, serving: e.serving ?? null, shardCount: e.shardCount, bytes: e.bytes },
        shards,
        pathsKnown: paths.length,
      };
    } finally {
      store.close();
    }
  },
  /** Start a TypeScript job on the ingested files and do NOT wait: `cancelTs` cancels it through the production client. */
  async startTs(input: { identity: Input["identity"] }) {
    if (ingested === null) throw new Error("nothing ingested");
    const identity = makeSnapshotIdentity(input.identity);
    if (identity === null) throw new Error("identity rejected");
    const payload = payloadOf(ingested.files);
    if (payload === null) throw new Error("payload too large");
    const key = snapshotKeyFor(identity, await configFingerprint(ingested.files, "typescript"), "typescript");
    jobSettled = false;
    const pending = client.analyze({ key, language: "typescript", files: payload, inputComplete: true });
    void pending.then(() => {
      jobSettled = true;
    });
    pyJob = { key, pending };
    return { started: true };
  },
  /** Wait `afterMs`, then cancel the job `startTs` started; same measurement as `cancelPython` (SW clock, ack from the offscreen tap). */
  async cancelTs(input: { afterMs: number }) {
    await new Promise((r) => setTimeout(r, input.afterMs));
    const settledEarly = jobSettled;
    const out = await (harness as { cancelPython(): Promise<unknown> }).cancelPython();
    return { ...(out as object), finishedBeforeCancel: settledEarly };
  },
  /**
   * The extends-a-package variant (CIB-91): the same production path as `analyze`, then what the store holds. Reads the store the way a
   * default reader does (partial entries invisible) and the way an opted-in reader does, so the harness can judge the physical guard.
   */
  async analyzePartial(input: Input) {
    const identity = makeSnapshotIdentity(input.identity);
    if (identity === null) throw new Error("partial fixture identity rejected");
    const files = new Map(Object.entries(input.files).map(([p, t]): [string, Uint8Array] => [p, enc.encode(t)]));
    const language = languageOfPath("src/main.ts");
    if (language === null) throw new Error("no language");
    const reply = await analyze({ identity, language, files, coverage: { complete: true } });
    const key = snapshotKeyFor(identity, await configFingerprint(files, language), language);
    const store = await openShardStore();
    try {
      const view = (e: { completeness: string; bytes: number; shardCount: number }) => ({
        completeness: e.completeness,
        bytes: e.bytes,
        shardCount: e.shardCount,
      });
      const allEntries = (await store.list({ includePartial: true })).map(view);
      const defaultEntries = (await store.list()).map(view);
      // The raw record as stored (what a build that predates partial entries would also see): which fields exist and whether any value
      // carries repository text. Only the flag may be stored, never a reason string (they can embed repository text).
      const rawPartialManifests = (await rawManifests())
        .filter((m) => m["completeness"] === "partial")
        .map((m) => ({
          state: m["state"],
          keys: Object.keys(m).sort(),
          serving: m["serving"],
          carriesReasonText: JSON.stringify(m).includes("missing-base"),
        }));
      const def = await store.getShard(key, "src/main.ts");
      const opted = await store.getShard(key, "src/main.ts", { acceptPartial: true });
      return {
        reply,
        allEntries,
        defaultEntries,
        defaultRead: def.ok ? "ok" : def.reason,
        partialRead: opted.ok ? (opted.partial === true ? "partial" : "complete") : opted.reason,
        rawPartialManifests,
      };
    } finally {
      store.close();
    }
  },
  /**
   * Python through the PRODUCTION client, port and analysis step (swAnalysis.createAnalysis) with `language: "python"`. The service worker's
   * routing switch (PYTHON_ANALYSIS_ENABLED, swHandler) is not involved: this calls the analysis step directly, so the shipped routing stays
   * as it is. Shards are read back from the real IndexedDB store for the `.py` paths and for every path in `probePaths` (a non-Python file
   * that must have no shard).
   */
  async analyzePython(input: Input & { probePaths: string[] }) {
    const identity = makeSnapshotIdentity(input.identity);
    if (identity === null) throw new Error("py fixture identity rejected");
    const files = new Map(Object.entries(input.files).map(([p, t]): [string, Uint8Array] => [p, enc.encode(t)]));
    const t0 = performance.now();
    const reply = await analyze({ identity, language: "python", files, coverage: { complete: true } });
    const ms = performance.now() - t0;
    const key = snapshotKeyFor(identity, await configFingerprint(files, "python"), "python");
    const store = await openShardStore();
    const shards: Record<string, string> = {};
    const absent: string[] = [];
    try {
      const entries = await store.list();
      for (const path of [...Object.keys(input.files).filter((p) => /\.pyi?$/.test(p)), ...input.probePaths]) {
        const got = await store.getShard(key, path);
        if (got.ok) shards[path] = b64(got.bytes);
        else absent.push(path);
      }
      return { reply, shards, absent, storeEntries: entries.length, ms, analyzer: key.analyzer };
    } finally {
      store.close();
    }
  },
  /** Start a Python job and do NOT wait for it: the caller cancels it. Resolves once the request was handed to the production client. */
  async startPython(input: Input) {
    const identity = makeSnapshotIdentity(input.identity);
    if (identity === null) throw new Error("py fixture identity rejected");
    const files = new Map(Object.entries(input.files).map(([p, t]): [string, Uint8Array] => [p, enc.encode(t)]));
    const payload = payloadOf(files);
    if (payload === null) throw new Error("py fixture payload too large");
    const key = snapshotKeyFor(identity, await configFingerprint(files, "python"), "python");
    pyJob = { key, pending: client.analyze({ key, language: "python", files: payload, inputComplete: true }) };
    return { started: true, tapAt: tap.length };
  },
  /** Cancel the job started by startPython through the production client and report the outcome, both clocks and what came back. */
  async cancelPython() {
    if (pyJob === null) throw new Error("no python job started");
    const job = pyJob;
    const from = tap.length;
    const forceBefore = forceReleases;
    const t0 = performance.now();
    const outcome = await client.cancel(job.key);
    const clientMs = performance.now() - t0;
    // The client resolves `ack-timeout` at 250 ms whether or not an ack follows; keep looking for the ack for a while after that.
    const end = performance.now() + 3000;
    while (performance.now() < end && !tap.slice(from).some((m) => m.type === "cancel-ack"))
      await new Promise((r) => setTimeout(r, 20));
    const since = tap.slice(from);
    const ack = since.find((m) => m.type === "cancel-ack");
    const verdict = await job.pending;
    return {
      outcome,
      clientMs,
      ackMs: ack === undefined ? null : ack.t - t0,
      jobVerdict: verdict.status === "unavailable" ? `unavailable/${verdict.reason}` : verdict.status,
      resultMessagesAfterCancel: since.filter((m) => m.type === "result").length,
      forceReleasedByClient: forceReleases - forceBefore,
      tapSinceCancel: since.map((m) => ({ dtMs: m.t - t0, type: m.type, kind: m.kind })),
    };
  },
  /**
   * Count `chrome.offscreen.createDocument` calls from now on (the production lifecycle's too: it looks the function up at call time), so
   * the cancelLoad phase can show the offscreen document was never created, not merely absent when it looked.
   */
  watchOffscreen(): { watching: true } {
    const off = (chrome as { offscreen: { createDocument: (...a: unknown[]) => Promise<unknown> } }).offscreen;
    if (!offscreenWatched) {
      const create = off.createDocument.bind(off);
      off.createDocument = (...a: unknown[]) => {
        offscreenCreates++;
        return create(...a);
      };
      offscreenWatched = true;
    }
    return { watching: true };
  },
  offscreenCreates(): number {
    return offscreenCreates;
  },
  /**
   * Wrap three globals so every registry phase change of an index job is paired, in the same synchronous run, with a call the marks record
   * (see phaseMarks.mjs): the snapshot tarball `fetch` (downloading), `new DecompressionStream` (extracting) and `crypto.subtle.digest`
   * (indexing). Each wrapper stamps a mark and delegates UNCHANGED (same arguments, same `this`, same result). Production code resolves
   * these globals at call time (`options.fetchFn ?? fetch`, `new DecompressionStream`, `crypto.subtle` as a default parameter).
   */
  watchPhases(): { watching: true } {
    if (phasesWatched) return { watching: true };
    const g = globalThis as unknown as Record<string, unknown>;
    const realDecompression = g["DecompressionStream"] as new (...a: unknown[]) => unknown;
    g["DecompressionStream"] = new Proxy(realDecompression, {
      construct(target, args, newTarget) {
        phaseMarks.mark("extracting");
        return Reflect.construct(target, args, newTarget);
      },
    });
    const realFetch = g["fetch"] as (...a: unknown[]) => unknown;
    g["fetch"] = function (this: unknown, ...args: unknown[]) {
      if (isSnapshotTarballUrl(args[0])) phaseMarks.mark("downloading");
      return Reflect.apply(realFetch, this, args);
    };
    const subtle = crypto.subtle as unknown as { digest: (...a: unknown[]) => unknown };
    const realDigest = subtle.digest;
    subtle.digest = function (this: unknown, ...args: unknown[]) {
      phaseMarks.mark("indexing");
      return Reflect.apply(realDigest, this, args);
    };
    phasesWatched = true;
    return { watching: true };
  },
  /**
   * Wrap `AbortController.prototype.abort` so each distinct controller's first abort AFTER the armed timer fired is stamped (worker clock;
   * see abortStamps.mjs for the heuristic and its NOT_VERIFIED limits). The wrapper stamps, then delegates UNCHANGED (same `this`, same
   * arguments, same result). Data only.
   */
  watchAborts(): { watching: true } {
    if (abortsWatched) return { watching: true };
    const proto = AbortController.prototype as unknown as { abort: (...a: unknown[]) => unknown };
    const realAbort = proto.abort;
    proto.abort = function (this: unknown, ...args: unknown[]) {
      abortStamps.onAbort(this);
      return Reflect.apply(realAbort, this, args);
    };
    abortsWatched = true;
    return { watching: true };
  },
  /**
   * Arm ONE timer inside this worker, due `afterMs` from now. When it fires it stamps `firedAt`, then tells every tab's content script
   * (`cbx-fire`) so the cancel is sent from the page's own world through the production message path. The same record carries, stamped here at the
   * fire, the worker clock (`firedAt`, `firedPerfMs`), the offscreen creations so far and the job phase from the phase marks
   * (`watchPhases`; source `worker-at-fire`): `phaseAtFire` is the last mark at the fire and `phaseAtDue` the last mark at or before
   * `dueAt`. The registry is closure-private to the background entrypoint, so the marks stand in for it. The phase the production status
   * handler answers after the fire is kept as `roundtripPhase`, data only (a blocked worker answers the later phase). Stamps are epoch milliseconds
   * (performance.timeOrigin + performance.now()), comparable with the content script's. The delay from `dueAt` to `firedAt` is the
   * event-loop starvation of this worker; it is read with `takeFires`, never through a debugger interrupt.
   */
  armFire(input: { afterMs: number }): { armedAt: number; dueAt: number } {
    const armedAt = epochMs();
    const dueAt = armedAt + input.afterMs;
    phaseMarks.reset();
    abortStamps.arm();
    setTimeout(() => {
      // Stamped in this worker at the moment the timer runs, before anything is awaited: the worker clock and what only the worker knows.
      const firedAt = epochMs();
      const firedPerfMs = performance.now();
      abortStamps.listen();
      const probe = schedulerProbe(globalThis);
      const offscreenCreatesAtFire = offscreenCreates;
      const phaseAtFire = phaseMarks.current()?.phase ?? null;
      const phaseAtDue = phaseMarks.phaseAt(dueAt);
      const marks = phaseMarks.list().slice(0, 50);
      const markCounts = phaseMarks.counts();
      const tabs = (chrome as { tabs: ChromeTabs }).tabs;
      void tabs
        .query({})
        .then((all) =>
          Promise.all(
            all.map((tab) => tabs.sendMessage(tab.id, { kind: "cbx-fire", dueAt, firedAt }).catch(() => null)),
          ),
        )
        .then((replies) => {
          // The content script answers `cbx-fire` with the job phase the production status handler gave when asked right after the fire
          // (before the cancel was sent); the first string wins, the page's own poll is never consulted. Data only, never a judgement.
          const roundtripPhase =
            replies
              .map((r) => (r as { phase?: unknown } | null)?.phase)
              .find((p): p is string => typeof p === "string") ?? null;
          fires.push({
            dueAt,
            firedAt,
            firedPerfMs,
            offscreenCreatesAtFire,
            phaseAtFire,
            phaseAtDue,
            phaseSource: "worker-at-fire",
            marks,
            markCounts,
            roundtripPhase,
            sentAt: epochMs(),
            schedulerProbe: probe,
          });
        });
    }, input.afterMs);
    return { armedAt, dueAt };
  },
  /** The fire records with the abort stamps read NOW (aborts land after the fire record is pushed, so they are attached at take time). */
  takeFires(): ((typeof fires)[number] & { abortAts: number[] })[] {
    const abortAts = abortStamps.list();
    return fires.splice(0).map((f) => ({ ...f, abortAts }));
  },
  /** A fetch from the service worker to a URL the harness chose, to prove the Network channel records this target. */
  async probeFetch(url: string): Promise<string> {
    try {
      const r = await fetch(url, { cache: "no-store" });
      return `status ${r.status}`;
    } catch (e) {
      return `error ${(e as Error).name}`;
    }
  },
};

(globalThis as unknown as { __cbx: typeof harness }).__cbx = harness;
