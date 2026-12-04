// Binary-safe framing for the runtime transport (CIB-28). chrome.runtime messages are JSON-serialised in Chromium, so a Uint8Array
// arrives as a plain object. A protocol message that carries file bytes (an `analyze` request with `bytes` files, a `result`
// with shards) is therefore sent as a sequence of JSON-safe frames:
//   begin: the message with each `bytes` replaced by its size, then
//   chunk: one slice of one file as canonical base64, strictly in order (blob index and offset must be the next expected ones).
// Every chunk is exactly CHUNK_BYTES except the last of a file, so the decoder knows the exact size before it decodes and a text of
// any other length is refused without allocation. Caps: LIMITS.maxFiles / maxTotalBytes per message and at most MAX_ASSEMBLIES
// messages (and maxTotalBytes declared bytes in total) in reassembly at once; the oldest is evicted first. Any violation drops the
// partial message and delivers a poison message for that id, so the receiving protocol layer fails the request closed
// (unavailable / bad-request), never an empty success. Time is O(total bytes): each byte is encoded and decoded once.

import { decodeBase64, encodeBase64 } from "./base64";
import { CHANNEL, LIMITS, PROTOCOL_VERSION, WIRE_CHANNEL } from "./protocol";

export { WIRE_CHANNEL };
export const CHUNK_BYTES = 3 * 256 * 1024; // a multiple of 3: every chunk but the last of a file encodes without padding
export const MAX_ASSEMBLIES = 4;
export const SEEN_MEMORY = 1024;

type Obj = Record<string, unknown>;
type Slots = { entries: unknown[]; rebuild: (entries: unknown[]) => Obj; limit: number };

function isPlain(x: unknown): x is Obj {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const proto = Object.getPrototypeOf(x);
  return proto === Object.prototype || proto === null;
}
const hasExactKeys = (o: Obj, keys: readonly string[]): boolean =>
  Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

/**
 * Where a message keeps its byte entries (`files.entries` of an analyze, `verdict.shards` and the optional `verdict.refs` of a result),
 * or null if it has none. A result's `refs` travel after its shards in one blob sequence and are split off again by the shard count.
 */
function slotsOf(msg: Obj): Slots | null {
  if (msg["type"] === "analyze") {
    const files = msg["files"];
    if (!isPlain(files) || files["kind"] !== "bytes" || !Array.isArray(files["entries"])) return null;
    return {
      entries: files["entries"],
      rebuild: (entries) => ({ ...msg, files: { ...files, entries } }),
      limit: LIMITS.maxFiles,
    };
  }
  if (msg["type"] === "result") {
    const v = msg["verdict"];
    if (!isPlain(v) || (v["status"] !== "complete" && v["status"] !== "partial") || !Array.isArray(v["shards"]))
      return null;
    const shards = v["shards"];
    const refs = v["refs"];
    if (refs === undefined)
      return {
        entries: shards,
        rebuild: (entries) => ({ ...msg, verdict: { ...v, shards: entries } }),
        limit: LIMITS.maxFiles,
      };
    if (!Array.isArray(refs) || shards.length > LIMITS.maxFiles || refs.length > LIMITS.maxFiles) return null;
    return {
      entries: [...shards, ...refs],
      rebuild: (entries) => ({
        ...msg,
        verdict: { ...v, shards: entries.slice(0, shards.length), refs: entries.slice(shards.length) },
      }),
      limit: 2 * LIMITS.maxFiles,
    };
  }
  return null;
}

/** Frames for one outgoing (already validated) protocol message; a message without bytes is a single unframed element. */
export function* encodeMessage(msg: Obj): Generator<unknown> {
  const slots = slotsOf(msg);
  if (slots === null) {
    yield msg;
    return;
  }
  const files = slots.entries as { path: string; bytes: Uint8Array }[];
  const id = msg["id"];
  const head = { channel: WIRE_CHANNEL, v: PROTOCOL_VERSION, id };
  yield {
    ...head,
    kind: "begin",
    body: slots.rebuild(files.map((e) => ({ path: e.path, bytes: e.bytes.byteLength }))),
  };
  for (let blob = 0; blob < files.length; blob++) {
    const bytes = (files[blob] as { bytes: Uint8Array }).bytes;
    for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_BYTES) {
      const data = encodeBase64(bytes.subarray(offset, offset + CHUNK_BYTES));
      yield { ...head, kind: "chunk", blob, offset, data };
    }
  }
}

type Assembly = {
  id: string;
  rebuild: Slots["rebuild"];
  paths: unknown[];
  sizes: number[];
  out: Uint8Array[];
  declared: number;
  blob: number;
  offset: number;
};

export interface Assembler {
  /** Feed one raw message already known to come from the right sender. Never throws. */
  accept(raw: unknown): void;
  /** Drop a partial message without poisoning (the request was cancelled). True if one was in reassembly. */
  drop(id: string): boolean;
  reset(): void;
}

/** `poison` is the message type the receiving protocol parser rejects for that id: it makes the request fail closed. */
export function createAssembler(deliver: (message: unknown) => void, poison: "analyze" | "result"): Assembler {
  const live = new Map<string, Assembly>();
  const seen = new Set<string>();
  const remember = (id: string): void => {
    seen.add(id);
    if (seen.size > SEEN_MEMORY) seen.delete(seen.values().next().value as string);
  };
  const fail = (id: string): undefined => {
    live.delete(id);
    remember(id);
    deliver({ channel: CHANNEL, v: PROTOCOL_VERSION, type: poison, id });
    return undefined;
  };
  const declaredTotal = (): number => [...live.values()].reduce((n, a) => n + a.declared, 0);

  function skipEmpty(a: Assembly): void {
    while (a.blob < a.sizes.length && a.sizes[a.blob] === 0) {
      a.out[a.blob] = new Uint8Array(0);
      a.blob++;
    }
  }
  function finishIfComplete(a: Assembly): void {
    skipEmpty(a);
    if (a.blob < a.sizes.length) return;
    live.delete(a.id);
    remember(a.id);
    deliver(a.rebuild(a.paths.map((path, i) => ({ path, bytes: a.out[i] }))));
  }

  function begin(id: string, bodyRaw: unknown): undefined {
    if (live.has(id) || seen.has(id)) return undefined; // a replayed begin never restarts or replaces a message
    const slots = isPlain(bodyRaw) && bodyRaw["id"] === id ? slotsOf(bodyRaw) : null;
    if (slots === null || slots.entries.length > slots.limit) return fail(id);
    const paths: unknown[] = [];
    const sizes: number[] = [];
    let total = 0;
    for (const e of slots.entries) {
      if (!isPlain(e) || !hasExactKeys(e, ["path", "bytes"])) return fail(id);
      const size = e["bytes"];
      if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return fail(id);
      total += size;
      if (total > LIMITS.maxTotalBytes) return fail(id); // before any buffer exists
      paths.push(e["path"]);
      sizes.push(size);
    }
    while (live.size >= MAX_ASSEMBLIES || declaredTotal() + total > LIMITS.maxTotalBytes) {
      const oldest = live.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      fail(oldest);
    }
    const a: Assembly = { id, rebuild: slots.rebuild, paths, sizes, out: [], declared: total, blob: 0, offset: 0 };
    live.set(id, a);
    finishIfComplete(a);
    return undefined;
  }

  function chunk(id: string, o: Obj): undefined {
    const a = live.get(id);
    if (a === undefined) return undefined; // replay after completion, or evicted: nothing to extend
    const size = a.sizes[a.blob];
    if (size === undefined || o["blob"] !== a.blob || o["offset"] !== a.offset) return fail(id); // gap, repeat or reorder
    const n = Math.min(CHUNK_BYTES, size - a.offset);
    const bytes = decodeBase64(o["data"], n);
    if (bytes === null) return fail(id);
    const buf = a.out[a.blob] ?? new Uint8Array(size);
    buf.set(bytes, a.offset);
    a.out[a.blob] = buf;
    a.offset += n;
    if (a.offset === size) {
      a.blob++;
      a.offset = 0;
    }
    finishIfComplete(a);
    return undefined;
  }

  return {
    accept(raw) {
      try {
        if (!isPlain(raw) || raw["channel"] !== WIRE_CHANNEL || raw["v"] !== PROTOCOL_VERSION) return;
        const id = raw["id"];
        if (typeof id !== "string" || !LIMITS.idPattern.test(id)) return;
        if (raw["kind"] === "begin" && hasExactKeys(raw, ["channel", "v", "id", "kind", "body"]))
          begin(id, raw["body"]);
        else if (raw["kind"] === "chunk" && hasExactKeys(raw, ["channel", "v", "id", "kind", "blob", "offset", "data"]))
          chunk(id, raw);
        else if (live.has(id)) fail(id); // a malformed frame for a message in progress kills that message
      } catch {
        // deliver() is the protocol layer's own entry; it must not take the listener down.
      }
    },
    drop: (id) => live.delete(id),
    reset: () => live.clear(),
  };
}
