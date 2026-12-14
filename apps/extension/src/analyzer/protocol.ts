// Typed, validated service-worker <-> offscreen analyzer protocol (CIB-27, ADR-0002 decision 4). Pure: no chrome.* call, no import
// of the analyzer, the fetcher or the snapshot loader, so both zones can share it. Every parser takes `unknown` and accepts only
// the exact documented shape: unknown keys, wrong types, oversized payloads and prototype-pollution keys are refused.
// KNOWN LIMITATION: the analyzer runs synchronously, so a cancel cannot interrupt a running job; only a cancel that arrives before
// the job starts is acknowledged, and a job that never answers is bounded by the client's 30 s forceRelease. The 250 ms ack target
// is NOT achievable mid-run until the analyzer runs in a worker (follow-up).
// A verdict on the wire carries no snapshot identity (same as analyzerHost): the service worker pairs it with the key it asked for.

import { MAX_PATH_BYTES } from "../defShard";
import { isSafePath } from "../pathSafety";
import { isWellFormedKey, type SnapshotKey } from "../snapshot";
import type { Cooperative } from "../sw/cooperative";
import { REF_OMITTED, type RefCoverage, type RefsOmitted } from "./refCoverage";

export { isSafePath };

export const CHANNEL = "codebax-analyzer";
export const PROTOCOL_VERSION = 1;
/** Channel of the binary-safe frames (see wire.ts). */
export const WIRE_CHANNEL = "codebax-analyzer-wire";

/** Is this message analyzer traffic (protocol or wire frame)? The control plane must not parse or answer it. */
export function isAnalyzerTraffic(x: unknown): boolean {
  if (typeof x !== "object" || x === null) return false;
  const c = (x as { channel?: unknown }).channel;
  return c === CHANNEL || c === WIRE_CHANNEL;
}

export const LIMITS = {
  idPattern: /^[A-Za-z0-9_-]{8,64}$/,
  maxLanguage: 32,
  maxRef: 128,
  maxPath: MAX_PATH_BYTES,
  maxKeyField: 64,
  maxFiles: 20_000,
  maxTotalBytes: 64 * 1024 * 1024,
  maxReasons: 8,
  maxCount: 2 ** 31 - 1,
  /** One CBXR entry; equals `MAX_REF_SHARD_BYTES` in refShard.ts (not imported: this module ships in the service worker; a test pins it). */
  maxRefBytes: 8 * 1024 * 1024,
} as const;

export type FileEntry = { path: string; bytes: Uint8Array };
/** Snapshot sources travel as bytes or as a reference the offscreen side resolves itself (never a URL: it must not fetch). */
export type FilesPayload = { kind: "bytes"; entries: FileEntry[] } | { kind: "ref"; ref: string };

export type PartialReason = "input-incomplete" | "index-partial" | "files-skipped";
export type UnavailableReason = "unsupported-language" | "analyzer-error" | "libs-unavailable" | "files-unavailable";
export type ErrorCode = "bad-request" | "internal";
export type ProgressPhase = "queued" | "indexing";

export type AnalyzeRequestMsg = {
  type: "analyze";
  id: string;
  key: SnapshotKey;
  language: string;
  files: FilesPayload;
  /** The loader's `coverage.complete`. */
  inputComplete: boolean;
};
export type CancelMsg = { type: "cancel"; id: string };

export type WireCoverage = { indexed: number; skipped: number };
/**
 * `refs` (CBXR, ADR-0012) is a separate, optional entry array (complete verdicts only: on a partial snapshot a symbol with no rows would read as "no usages", ADR-0012 section 5.4) keyed by DECLARING path, so the names stay safe paths and `shards` is
 * unchanged. A verdict without `refs` is valid; only the Python producer sends it, and nothing stores it yet.
 * `refCoverage` (refCoverage.ts, ADR-0012 section 5a) says what `refs` covers and, when `refs` is absent, why. It is optional for
 * compatibility, and its absence means "unknown", never "no usages". A partial verdict carries neither.
 */
export type WireVerdict =
  | { status: "complete"; shards: FileEntry[]; refs?: FileEntry[]; refCoverage?: RefCoverage; coverage: WireCoverage }
  | { status: "partial"; reasons: PartialReason[]; shards: FileEntry[]; coverage: WireCoverage; serving?: 1 }
  | { status: "unavailable"; reason: UnavailableReason };

/** `done` and `total` count files the indexer handled and will handle (real counts only, no percentage); only `indexing` carries them, both or neither, `done <= total`. */
export type ProgressMsg = { type: "progress"; id: string; phase: ProgressPhase; done?: number; total?: number };
export type ResultMsg = { type: "result"; id: string; verdict: WireVerdict };
export type CancelAckMsg = { type: "cancel-ack"; id: string };
export type ErrorMsg = { type: "error"; id: string; code: ErrorCode };

export type SwToOffscreen = AnalyzeRequestMsg | CancelMsg;
export type OffscreenToSw = ProgressMsg | ResultMsg | CancelAckMsg | ErrorMsg;

/** Envelope on every message; anything without it is not on this channel. */
export type Envelope<T> = { channel: typeof CHANNEL; v: typeof PROTOCOL_VERSION } & T;

export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };
const bad = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

// Exact key set: an own `__proto__`/`constructor`/`prototype` key is never in an expected set, so it is refused as an unknown key.
function plainObject(x: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
  const proto = Object.getPrototypeOf(x);
  if (proto !== Object.prototype && proto !== null) return null;
  const own = Object.keys(x);
  if (own.length !== keys.length || !keys.every((k) => own.includes(k))) return null;
  return x as Record<string, unknown>;
}

const isId = (x: unknown): x is string => typeof x === "string" && LIMITS.idPattern.test(x);
const isCount = (x: unknown): x is number =>
  Number.isSafeInteger(x) && !Object.is(x, -0) && (x as number) >= 0 && (x as number) <= LIMITS.maxCount;
/** One accepting step per entry: the checks of `parseEntries`, shared by its synchronous and sliced forms so they cannot drift. */
function entryAccumulator(budget: number, maxEntry: number): { out: FileEntry[]; take: (e: unknown) => boolean } {
  const seen = new Set<string>();
  const out: FileEntry[] = [];
  let total = 0;
  return {
    out,
    take(e) {
      const o = plainObject(e, ["path", "bytes"]);
      if (o === null) return false;
      // Each property is read once into a local: a getter cannot return a different value to the check and to the use.
      const path = o["path"];
      const bytes = o["bytes"];
      if (!isSafePath(path) || !(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer)) return false;
      const folded = path.toLowerCase();
      if (seen.has(folded)) return false; // duplicate or case-insensitive collision
      seen.add(folded);
      total += bytes.byteLength;
      if (bytes.byteLength > maxEntry || total > budget) return false;
      out.push({ path, bytes });
      return true;
    },
  };
}

function parseEntries(x: unknown, budget: number = LIMITS.maxTotalBytes, maxEntry = budget): FileEntry[] | null {
  if (!Array.isArray(x) || x.length > LIMITS.maxFiles) return null;
  const acc = entryAccumulator(budget, maxEntry);
  for (const e of x as unknown[]) if (!acc.take(e)) return null;
  return acc.out;
}

/**
 * `parseEntries` in slices (CIB-26): the same checks per entry, with a checkpoint between entries so a cancel message can run. The
 * length is read once and every entry is read once and copied into the output as it is validated, so a caller who changes the
 * array between slices cannot make the output differ from what was checked; nothing of the caller's array is held across a yield.
 * Resolves "aborted" when the cooperative `stop()` fired.
 */
async function parseEntriesSliced(x: unknown, co: Cooperative): Promise<FileEntry[] | null | "aborted"> {
  if (!Array.isArray(x) || x.length > LIMITS.maxFiles) return null;
  const acc = entryAccumulator(LIMITS.maxTotalBytes, LIMITS.maxTotalBytes);
  const verdict = await co.eachSliced(x as unknown[], (e) => !acc.take(e));
  return verdict === "aborted" ? "aborted" : verdict === "stopped" ? null : acc.out;
}

function parseKey(x: unknown): SnapshotKey | null {
  const o = plainObject(x, ["host", "repoId", "sha", "configFingerprint", "analyzer", "schemaVersion"]);
  if (o === null) return null;
  const a = plainObject(o["analyzer"], ["id", "version"]);
  if (a === null || typeof a["id"] !== "string" || typeof a["version"] !== "string") return null;
  if (a["id"].length > LIMITS.maxKeyField || a["version"].length > LIMITS.maxKeyField) return null;
  if (typeof o["host"] !== "string" || typeof o["sha"] !== "string" || typeof o["configFingerprint"] !== "string")
    return null;
  if (typeof o["repoId"] !== "number" || typeof o["schemaVersion"] !== "number") return null;
  const key = {
    host: o["host"],
    repoId: o["repoId"],
    sha: o["sha"],
    configFingerprint: o["configFingerprint"],
    analyzer: { id: a["id"], version: a["version"] },
    schemaVersion: o["schemaVersion"],
  } as SnapshotKey;
  return isWellFormedKey(key) && key.configFingerprint.length <= 256 ? key : null;
}

function parseFiles(x: unknown): FilesPayload | null {
  if (typeof x !== "object" || x === null) return null;
  const kind = (x as Record<string, unknown>)["kind"];
  if (kind === "bytes") {
    const o = plainObject(x, ["kind", "entries"]);
    const entries = o === null ? null : parseEntries(o["entries"]);
    return entries === null ? null : { kind: "bytes", entries };
  }
  if (kind === "ref") {
    const o = plainObject(x, ["kind", "ref"]);
    const ref = o?.["ref"];
    return typeof ref === "string" && ref.length > 0 && ref.length <= LIMITS.maxRef ? { kind: "ref", ref } : null;
  }
  return null;
}

function envelope(x: unknown): Record<string, unknown> | null {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
  const proto = Object.getPrototypeOf(x);
  if (proto !== Object.prototype && proto !== null) return null; // a class instance is not a structured-clone message
  const o = x as Record<string, unknown>;
  return o["channel"] === CHANNEL && o["v"] === PROTOCOL_VERSION ? o : null;
}

function strip(o: Record<string, unknown>): Record<string, unknown> {
  const { channel: _c, v: _v, ...rest } = o;
  return rest;
}

/** Wrap a message for sending. */
export function wrap<T extends SwToOffscreen | OffscreenToSw>(msg: T): Envelope<T> {
  return { channel: CHANNEL, v: PROTOCOL_VERSION, ...msg };
}

type AnalyzeHead = { id: string; key: SnapshotKey; language: string; inputComplete: boolean; rawFiles: unknown };

/** Everything of a SW-to-offscreen message except the entry walk of a `bytes` payload (cheap, synchronous). */
function parseSwHead(x: unknown): Parsed<SwToOffscreen> | { head: AnalyzeHead } {
  const env = envelope(x);
  if (env === null) return bad("not on the analyzer channel");
  const o = strip(env);
  if (o["type"] === "cancel") {
    const c = plainObject(o, ["type", "id"]);
    return c !== null && isId(c["id"]) ? { ok: true, value: { type: "cancel", id: c["id"] } } : bad("malformed cancel");
  }
  if (o["type"] !== "analyze") return bad("unknown type");
  const a = plainObject(o, ["type", "id", "key", "language", "files", "inputComplete"]);
  if (a === null || !isId(a["id"])) return bad("malformed analyze");
  const language = a["language"];
  if (typeof language !== "string" || language.length === 0 || language.length > LIMITS.maxLanguage)
    return bad("bad language");
  if (typeof a["inputComplete"] !== "boolean") return bad("bad inputComplete");
  const key = parseKey(a["key"]);
  if (key === null) return bad("bad key");
  return { head: { id: a["id"], key, language, inputComplete: a["inputComplete"], rawFiles: a["files"] } };
}

const analyzeOf = (h: AnalyzeHead, files: FilesPayload): Parsed<SwToOffscreen> => ({
  ok: true,
  value: { type: "analyze", id: h.id, key: h.key, language: h.language, files, inputComplete: h.inputComplete },
});

export function parseSwToOffscreen(x: unknown): Parsed<SwToOffscreen> {
  const h = parseSwHead(x);
  if ("ok" in h) return h;
  const files = parseFiles(h.head.rawFiles);
  return files === null ? bad("bad files") : analyzeOf(h.head, files);
}

/**
 * `parseSwToOffscreen` with the O(files) entry walk sliced by `co` (CIB-26, service-worker send path only): the same result for
 * every input, but a cancel can run between slices. Resolves "aborted" when `co`'s stop predicate fired.
 */
export async function parseSwToOffscreenSliced(
  x: unknown,
  co: Cooperative,
): Promise<Parsed<SwToOffscreen> | "aborted"> {
  const h = parseSwHead(x);
  if ("ok" in h) return h;
  const raw = h.head.rawFiles;
  if (typeof raw !== "object" || raw === null || (raw as Record<string, unknown>)["kind"] !== "bytes") {
    const files = parseFiles(raw);
    return files === null ? bad("bad files") : analyzeOf(h.head, files);
  }
  const o = plainObject(raw, ["kind", "entries"]);
  if (o === null) return bad("bad files");
  const entries = await parseEntriesSliced(o["entries"], co);
  if (entries === "aborted") return "aborted";
  return entries === null ? bad("bad files") : analyzeOf(h.head, { kind: "bytes", entries });
}

const PARTIAL: ReadonlySet<string> = new Set<PartialReason>(["input-incomplete", "index-partial", "files-skipped"]);
const UNAVAILABLE: ReadonlySet<string> = new Set<UnavailableReason>([
  "unsupported-language",
  "analyzer-error",
  "libs-unavailable",
  "files-unavailable",
]);

function parseCoverage(x: unknown): WireCoverage | null {
  const o = plainObject(x, ["indexed", "skipped"]);
  return o !== null && isCount(o["indexed"]) && isCount(o["skipped"])
    ? { indexed: o["indexed"], skipped: o["skipped"] }
    : null;
}

const sizeOf = (entries: readonly FileEntry[]): number => entries.reduce((n, e) => n + e.bytes.byteLength, 0);

/** `refs` is absent or an entry array whose bytes, together with the shards', stay within one message's total byte cap. */
function parseRefs(o: Record<string, unknown>, shards: FileEntry[]): { refs?: FileEntry[] } | null {
  if (!Object.hasOwn(o, "refs")) return {};
  const refs = parseEntries(o["refs"], LIMITS.maxTotalBytes - sizeOf(shards), LIMITS.maxRefBytes);
  return refs === null ? null : { refs };
}

const COUNT_KEYS = [
  "shardsComplete",
  "shardsPartial",
  "shardsOmittedCap",
  "shardsOmittedCodec",
  "symbols",
  "symbolsPartial",
  "abstained",
  "multi",
] as const;

/** Exact keys, each counter a capped count (shard counters together within `maxFiles`), counters consistent with each other. */
export function parseRefCoverage(x: unknown): RefCoverage | null {
  const hasOmitted = typeof x === "object" && x !== null && Object.hasOwn(x, "omitted");
  const o = plainObject(x, hasOmitted ? [...COUNT_KEYS, "omitted"] : COUNT_KEYS);
  if (o === null) return null;
  const c = {
    shardsComplete: o["shardsComplete"],
    shardsPartial: o["shardsPartial"],
    shardsOmittedCap: o["shardsOmittedCap"],
    shardsOmittedCodec: o["shardsOmittedCodec"],
    symbols: o["symbols"],
    symbolsPartial: o["symbolsPartial"],
    abstained: o["abstained"],
    multi: o["multi"],
  };
  const omitted = o["omitted"];
  if (!COUNT_KEYS.every((k) => isCount(c[k]))) return null;
  const n = c as Record<(typeof COUNT_KEYS)[number], number>;
  if (n.shardsComplete + n.shardsPartial + n.shardsOmittedCap + n.shardsOmittedCodec > LIMITS.maxFiles) return null;
  // A partial shard has a partial symbol and the other way round; partial symbols are symbols; every emitted shard has a symbol.
  if (
    n.symbolsPartial > n.symbols ||
    n.shardsPartial > n.symbolsPartial ||
    n.symbolsPartial > 0 !== n.shardsPartial > 0
  )
    return null;
  if (n.symbols < n.shardsComplete + n.shardsPartial) return null;
  if (hasOmitted && !(typeof omitted === "string" && REF_OMITTED.has(omitted))) return null;
  return hasOmitted ? { ...n, omitted: omitted as RefsOmitted } : n;
}

/** `refs` and `refCoverage` must tell the same story: delivered shards match the counters, and `omitted` means no `refs`. */
function parseRefInfo(
  o: Record<string, unknown>,
  shards: FileEntry[],
): { refs?: FileEntry[]; refCoverage?: RefCoverage } | null {
  const refs = parseRefs(o, shards);
  if (refs === null || !Object.hasOwn(o, "refCoverage")) return refs;
  const refCoverage = parseRefCoverage(o["refCoverage"]);
  if (refCoverage === null) return null;
  if (refCoverage.omitted !== undefined) return refs.refs === undefined ? { ...refs, refCoverage } : null;
  return refs.refs !== undefined && refs.refs.length === refCoverage.shardsComplete + refCoverage.shardsPartial
    ? { ...refs, refCoverage }
    : null;
}

const withRefs = (x: unknown, keys: readonly string[]): readonly string[] =>
  typeof x === "object" && x !== null
    ? [...keys, ...(["refs", "refCoverage"] as const).filter((k) => Object.hasOwn(x, k))]
    : keys;

function parseVerdict(x: unknown): WireVerdict | null {
  if (typeof x !== "object" || x === null) return null;
  const status = (x as Record<string, unknown>)["status"];
  if (status === "unavailable") {
    const o = plainObject(x, ["status", "reason"]);
    return o !== null && typeof o["reason"] === "string" && UNAVAILABLE.has(o["reason"])
      ? { status, reason: o["reason"] as UnavailableReason }
      : null;
  }
  if (status === "complete") {
    const o = plainObject(x, withRefs(x, ["status", "shards", "coverage"]));
    const shards = o === null ? null : parseEntries(o["shards"]);
    const coverage = o === null ? null : parseCoverage(o["coverage"]);
    const extra = o === null || shards === null ? null : parseRefInfo(o, shards);
    // A complete verdict that skipped a file, or that indexed nothing and carries no shards, is a contradiction (an empty success
    // could read as "no definitions"): reject instead of trusting it.
    return shards !== null &&
      extra !== null &&
      coverage !== null &&
      coverage.skipped === 0 &&
      coverage.indexed > 0 &&
      shards.length > 0
      ? { status, shards, ...extra, coverage }
      : null;
  }
  if (status === "partial") {
    const o = plainObject(
      x,
      Object.hasOwn(x, "serving")
        ? ["status", "reasons", "shards", "coverage", "serving"]
        : ["status", "reasons", "shards", "coverage"],
    );
    if (o === null || !Array.isArray(o["reasons"])) return null;
    const reasons = o["reasons"] as unknown[];
    if (reasons.length === 0 || reasons.length > LIMITS.maxReasons) return null;
    if (!reasons.every((r) => typeof r === "string" && PARTIAL.has(r)) || new Set(reasons).size !== reasons.length)
      return null;
    const shards = parseEntries(o["shards"]);
    const coverage = parseCoverage(o["coverage"]);
    if (shards === null || coverage === null) return null;
    const verdict = { status, reasons: reasons as PartialReason[], shards, coverage } as const;
    if (!("serving" in o)) return verdict;
    // The serving tag (ADR-0016 section 6.1) is exactly 1, and only an index-partial verdict with complete input and nothing skipped may carry it.
    return o["serving"] === 1 && reasons.length === 1 && reasons[0] === "index-partial" && coverage.skipped === 0
      ? { ...verdict, serving: 1 }
      : null;
  }
  return null;
}

export function parseOffscreenToSw(x: unknown): Parsed<OffscreenToSw> {
  const env = envelope(x);
  if (env === null) return bad("not on the analyzer channel");
  const o = strip(env);
  switch (o["type"]) {
    case "progress": {
      const counted = "done" in o || "total" in o;
      const p = plainObject(o, counted ? ["type", "id", "phase", "done", "total"] : ["type", "id", "phase"]);
      if (p === null || !isId(p["id"]) || (p["phase"] !== "queued" && p["phase"] !== "indexing"))
        return bad("malformed progress");
      if (!counted) return { ok: true, value: { type: "progress", id: p["id"], phase: p["phase"] } };
      const { done, total } = p;
      if (p["phase"] !== "indexing" || !isCount(done) || !isCount(total) || done > total)
        return bad("malformed progress");
      return { ok: true, value: { type: "progress", id: p["id"], phase: "indexing", done, total } };
    }
    case "cancel-ack": {
      const p = plainObject(o, ["type", "id"]);
      return p !== null && isId(p["id"])
        ? { ok: true, value: { type: "cancel-ack", id: p["id"] } }
        : bad("malformed cancel-ack");
    }
    case "error": {
      const p = plainObject(o, ["type", "id", "code"]);
      if (p === null || !isId(p["id"]) || (p["code"] !== "bad-request" && p["code"] !== "internal"))
        return bad("malformed error");
      return { ok: true, value: { type: "error", id: p["id"], code: p["code"] } };
    }
    case "result": {
      const p = plainObject(o, ["type", "id", "verdict"]);
      if (p === null || !isId(p["id"])) return bad("malformed result");
      const verdict = parseVerdict(p["verdict"]);
      return verdict === null
        ? bad("malformed verdict")
        : { ok: true, value: { type: "result", id: p["id"], verdict } };
    }
    default:
      return bad("unknown type");
  }
}

/** Best-effort id of a malformed-but-enveloped message, so the client can fail the matching request closed. */
export function peekId(x: unknown): string | null {
  const env = envelope(x);
  const id = env?.["id"];
  return isId(id) ? id : null;
}

/** What the runtime tells us about who sent a message (a subset of chrome.runtime.MessageSender). */
export type MessageSender = {
  id?: string | undefined;
  url?: string | undefined;
  tab?: unknown;
  frameId?: number | undefined;
};

/** Service worker accepts analyzer replies only from this extension's own offscreen document (never a tab / content script). */
export function senderIsOffscreen(s: MessageSender, runtimeId: string, offscreenUrl: string): boolean {
  return runtimeId !== "" && s.id === runtimeId && s.tab === undefined && s.url === offscreenUrl;
}

/** Offscreen accepts requests only from this extension's service worker: same id, no tab, and the worker script URL. */
export function senderIsServiceWorker(s: MessageSender, runtimeId: string, swUrl: string): boolean {
  return runtimeId !== "" && s.id === runtimeId && s.tab === undefined && s.url === swUrl;
}

/** The thin injectable transport. Production adapter over chrome.runtime lives in the entrypoints; tests inject a fake. */
export interface AnalyzerPort {
  send(message: unknown): Promise<void>;
  subscribe(handler: (message: unknown, sender: MessageSender) => void): () => void;
}
