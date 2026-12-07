import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FROM_OFFSCREEN, FROM_SW, key, OFFSCREEN_URL, RUNTIME_ID, SW_URL } from "../../tests/support/analyzerPort";
import {
  CHANNEL,
  LIMITS,
  type OffscreenToSw,
  PROTOCOL_VERSION,
  parseOffscreenToSw,
  parseSwToOffscreen,
  peekId,
  senderIsOffscreen,
  senderIsServiceWorker,
  wrap,
} from "./protocol";

const ID = "req-0001-abcdef";
const bytes = (n = 3): Uint8Array => new Uint8Array(n);
const analyze = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  channel: CHANNEL,
  v: PROTOCOL_VERSION,
  type: "analyze",
  id: ID,
  key: key(),
  language: "typescript",
  files: { kind: "bytes", entries: [{ path: "a.ts", bytes: bytes() }] },
  inputComplete: true,
  ...over,
});
const reply = (type: string, rest: Record<string, unknown> = {}): Record<string, unknown> => ({
  channel: CHANNEL,
  v: PROTOCOL_VERSION,
  type,
  id: ID,
  ...rest,
});
const complete = {
  status: "complete",
  shards: [{ path: "a.ts", bytes: bytes() }],
  coverage: { indexed: 1, skipped: 0 },
};

describe("parseSwToOffscreen accepts", () => {
  it("a valid analyze request with bytes", () => {
    expect(parseSwToOffscreen(analyze()).ok).toBe(true);
  });
  it("a valid analyze request with a reference", () => {
    expect(parseSwToOffscreen(analyze({ files: { kind: "ref", ref: "blob-1" } })).ok).toBe(true);
  });
  it("a cancel", () => {
    expect(parseSwToOffscreen(reply("cancel")).ok).toBe(true);
  });
  it("what wrap() produces", () => {
    const m = wrap({ type: "cancel", id: ID });
    expect(parseSwToOffscreen(m)).toEqual({ ok: true, value: { type: "cancel", id: ID } });
  });
});

describe("parseSwToOffscreen negative corpus", () => {
  const huge = new Uint8Array(LIMITS.maxTotalBytes + 1);
  const cases: [string, unknown][] = [
    ["null", null],
    ["a string", "analyze"],
    ["an array", []],
    ["no envelope", { type: "cancel", id: ID }],
    ["wrong channel", analyze({ channel: "other" })],
    ["wrong version", analyze({ v: 2 })],
    ["unknown type", reply("shutdown")],
    ["a reply type sent the wrong way", reply("result", { verdict: complete })],
    ["extra key on analyze", analyze({ extra: 1 })],
    [
      "missing inputComplete",
      (() => {
        const m = analyze();
        delete m["inputComplete"];
        return m;
      })(),
    ],
    ["inputComplete as string", analyze({ inputComplete: "true" })],
    ["inputComplete as 1", analyze({ inputComplete: 1 })],
    ["id too short", analyze({ id: "abc" })],
    ["id with slash", analyze({ id: "../../etc/passwd" })],
    ["id number", analyze({ id: 12345678 })],
    ["id too long", analyze({ id: "a".repeat(65) })],
    ["empty language", analyze({ language: "" })],
    ["huge language", analyze({ language: "x".repeat(LIMITS.maxLanguage + 1) })],
    ["numeric language", analyze({ language: 7 })],
    ["key with short sha", analyze({ key: key("abc") })],
    ["key with extra field", analyze({ key: { ...key(), extra: 1 } })],
    ["key host other", analyze({ key: { ...key(), host: "evil.example" } })],
    ["key repoId NaN", analyze({ key: { ...key(), repoId: Number.NaN } })],
    ["key as string", analyze({ key: "k" })],
    ["files unknown kind", analyze({ files: { kind: "url", url: "https://x" } })],
    ["files ref empty", analyze({ files: { kind: "ref", ref: "" } })],
    ["files ref huge", analyze({ files: { kind: "ref", ref: "r".repeat(LIMITS.maxRef + 1) } })],
    ["files bytes as plain array", analyze({ files: { kind: "bytes", entries: [{ path: "a.ts", bytes: [1, 2] }] } })],
    [
      "files duplicate path",
      analyze({
        files: {
          kind: "bytes",
          entries: [
            { path: "a", bytes: bytes() },
            { path: "a", bytes: bytes() },
          ],
        },
      }),
    ],
    ["files empty path", analyze({ files: { kind: "bytes", entries: [{ path: "", bytes: bytes() }] } })],
    [
      "files path too long",
      analyze({ files: { kind: "bytes", entries: [{ path: "p".repeat(LIMITS.maxPath + 1), bytes: bytes() }] } }),
    ],
    ["files over total byte cap", analyze({ files: { kind: "bytes", entries: [{ path: "a", bytes: huge }] } })],
    [
      "files over count cap",
      analyze({
        files: {
          kind: "bytes",
          entries: Array.from({ length: LIMITS.maxFiles + 1 }, (_, i) => ({ path: `f${i}`, bytes: bytes(0) })),
        },
      }),
    ],
    ["entry with extra key", analyze({ files: { kind: "bytes", entries: [{ path: "a", bytes: bytes(), mode: 1 }] } })],
    [
      "__proto__ own key on envelope",
      JSON.parse(`{"channel":"${CHANNEL}","v":1,"type":"cancel","id":"${ID}","__proto__":{"admin":true}}`),
    ],
    ["__proto__ own key in key", analyze({ key: JSON.parse(`{"__proto__":{"x":1},"host":"github.com"}`) })],
    [
      "constructor key in files",
      analyze({ files: JSON.parse(`{"kind":"ref","ref":"r","constructor":{"prototype":{}}}`) }),
    ],
    ["class instance instead of plain object", analyze({ key: new (class K {})() })],
    ["cancel with extra key", reply("cancel", { reason: "x" })],
  ];
  it.each(cases)("rejects %s", (_name, msg) => {
    expect(parseSwToOffscreen(msg).ok).toBe(false);
  });
  it("refuses a counted progress carrying an own __proto__ key", () => {
    const r = parseOffscreenToSw(
      JSON.parse(
        `{"channel":"${CHANNEL}","v":1,"type":"progress","id":"${ID}","phase":"indexing","done":1,"total":2,"__proto__":{"polluted":1}}`,
      ),
    );
    expect(r.ok).toBe(false);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
  it("does not pollute Object.prototype", () => {
    parseSwToOffscreen(
      JSON.parse(`{"channel":"${CHANNEL}","v":1,"type":"cancel","id":"${ID}","__proto__":{"polluted":1}}`),
    );
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
});

describe("parseOffscreenToSw", () => {
  it.each([
    ["progress", reply("progress", { phase: "indexing" })],
    ["counted progress", reply("progress", { phase: "indexing", done: 3, total: 10 })],
    ["count at the cap", reply("progress", { phase: "indexing", done: 2 ** 31 - 1, total: 2 ** 31 - 1 })],
    ["finished counted progress", reply("progress", { phase: "indexing", done: 0, total: 0 })],
    ["cancel-ack", reply("cancel-ack")],
    ["error", reply("error", { code: "internal" })],
    ["complete result", reply("result", { verdict: complete })],
    ["partial result", reply("result", { verdict: { ...complete, status: "partial", reasons: ["index-partial"] } })],
    ["unavailable result", reply("result", { verdict: { status: "unavailable", reason: "analyzer-error" } })],
  ])("accepts %s", (_n, msg) => {
    const r = parseOffscreenToSw(msg);
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.value as OffscreenToSw).id).toBe(ID);
  });

  const withVerdict = (verdict: unknown): Record<string, unknown> => reply("result", { verdict });
  const cases: [string, unknown][] = [
    ["no envelope", { type: "cancel-ack", id: ID }],
    ["unknown type", reply("pong")],
    ["request type sent the wrong way", reply("analyze")],
    ["progress bad phase", reply("progress", { phase: "done" })],
    ["progress done without total", reply("progress", { phase: "indexing", done: 1 })],
    ["progress total without done", reply("progress", { phase: "indexing", total: 1 })],
    ["progress done above total", reply("progress", { phase: "indexing", done: 4, total: 3 })],
    ["progress negative done", reply("progress", { phase: "indexing", done: -1, total: 3 })],
    ["progress fractional total", reply("progress", { phase: "indexing", done: 1, total: 2.5 })],
    ["progress string count", reply("progress", { phase: "indexing", done: "1", total: 3 })],
    ["progress count above the limit", reply("progress", { phase: "indexing", done: 1, total: 2 ** 31 + 1 })],
    ["progress count exactly 2 ** 31", reply("progress", { phase: "indexing", done: 1, total: 2 ** 31 })],
    ["progress negative zero done", reply("progress", { phase: "indexing", done: -0, total: 3 })],
    ["progress negative zero total", reply("progress", { phase: "indexing", done: 0, total: -0 })],
    ["progress NaN done", reply("progress", { phase: "indexing", done: Number.NaN, total: 3 })],
    ["progress Infinity total", reply("progress", { phase: "indexing", done: 1, total: Number.POSITIVE_INFINITY })],
    ["queued progress with counts", reply("progress", { phase: "queued", done: 0, total: 3 })],
    ["progress with a percentage", reply("progress", { phase: "indexing", done: 1, total: 3, percent: 33 })],
    ["error bad code", reply("error", { code: "oops" })],
    ["result with no verdict", reply("result")],
    ["verdict unknown status", withVerdict({ status: "cancelled" })],
    ["empty success (no shards key)", withVerdict({ status: "complete", coverage: { indexed: 0, skipped: 0 } })],
    ["complete that skipped files", withVerdict({ ...complete, coverage: { indexed: 1, skipped: 1 } })],
    ["complete with extra cacheable key", withVerdict({ ...complete, cacheable: true })],
    ["partial with no reasons", withVerdict({ ...complete, status: "partial", reasons: [] })],
    ["partial with unknown reason", withVerdict({ ...complete, status: "partial", reasons: ["fine"] })],
    [
      "partial with duplicate reasons",
      withVerdict({ ...complete, status: "partial", reasons: ["index-partial", "index-partial"] }),
    ],
    ["unavailable with unknown reason", withVerdict({ status: "unavailable", reason: "because" })],
    ["negative coverage", withVerdict({ ...complete, coverage: { indexed: -1, skipped: 0 } })],
    ["fractional coverage", withVerdict({ ...complete, coverage: { indexed: 1.5, skipped: 0 } })],
    ["shards not an array", withVerdict({ ...complete, shards: new Map() })],
    ["shard bytes as string", withVerdict({ ...complete, shards: [{ path: "a", bytes: "xx" }] })],
    [
      "oversized shards",
      withVerdict({ ...complete, shards: [{ path: "a", bytes: new Uint8Array(LIMITS.maxTotalBytes + 1) }] }),
    ],
    [
      "__proto__ in verdict",
      withVerdict(JSON.parse(`{"status":"unavailable","reason":"analyzer-error","__proto__":{"x":1}}`)),
    ],
  ];
  it.each(cases)("rejects %s", (_name, msg) => {
    expect(parseOffscreenToSw(msg).ok).toBe(false);
  });
});

describe("peekId", () => {
  it("returns the id of an enveloped message and null otherwise", () => {
    expect(peekId(reply("anything"))).toBe(ID);
    expect(peekId({ id: ID })).toBeNull();
    expect(peekId(reply("x", { id: "bad id" }))).toBeNull();
    expect(peekId(null)).toBeNull();
  });
});

describe("sender checks", () => {
  it("accepts only the offscreen document of this extension", () => {
    expect(senderIsOffscreen(FROM_OFFSCREEN, RUNTIME_ID, OFFSCREEN_URL)).toBe(true);
    expect(senderIsOffscreen({ ...FROM_OFFSCREEN, id: "other" }, RUNTIME_ID, OFFSCREEN_URL)).toBe(false);
    expect(senderIsOffscreen({ id: RUNTIME_ID }, RUNTIME_ID, OFFSCREEN_URL)).toBe(false);
    expect(senderIsOffscreen(FROM_SW, RUNTIME_ID, OFFSCREEN_URL)).toBe(false);
    expect(senderIsOffscreen({ ...FROM_OFFSCREEN, tab: { id: 1 } }, RUNTIME_ID, OFFSCREEN_URL)).toBe(false);
    expect(senderIsOffscreen({ url: OFFSCREEN_URL }, RUNTIME_ID, OFFSCREEN_URL)).toBe(false);
    expect(senderIsOffscreen(FROM_OFFSCREEN, "", OFFSCREEN_URL)).toBe(false);
  });
  it("accepts only the service worker of this extension, never a page or content script", () => {
    expect(senderIsServiceWorker(FROM_SW, RUNTIME_ID, SW_URL)).toBe(true);
    const page = { id: RUNTIME_ID, url: "https://github.com/o/r/blob/x/a.ts", tab: { id: 3 }, frameId: 0 };
    expect(senderIsServiceWorker(page, RUNTIME_ID, SW_URL)).toBe(false);
    expect(senderIsServiceWorker({ url: "https://evil.example/" }, RUNTIME_ID, SW_URL)).toBe(false);
    expect(senderIsServiceWorker({ ...FROM_SW, id: "other-extension" }, RUNTIME_ID, SW_URL)).toBe(false);
    expect(senderIsServiceWorker(FROM_OFFSCREEN, RUNTIME_ID, SW_URL)).toBe(false);
    expect(senderIsServiceWorker({ id: RUNTIME_ID, url: `${SW_URL}?x=1` }, RUNTIME_ID, SW_URL)).toBe(false);
  });
});

describe("path grammar (extractor rules) for request files and returned shards", () => {
  const entry = (path: string): Record<string, unknown> => ({ path, bytes: bytes() });
  const req = (...paths: string[]): Record<string, unknown> =>
    analyze({ files: { kind: "bytes", entries: paths.map(entry) } });
  const res = (...paths: string[]): Record<string, unknown> =>
    reply("result", { verdict: { ...complete, shards: paths.map(entry) } });
  const bad: [string, string[]][] = [
    ["traversal", ["../etc/passwd"]],
    ["embedded traversal", ["a/../../b.ts"]],
    ["dot segment", ["a/./b.ts"]],
    ["absolute", ["/etc/passwd"]],
    ["empty segment", ["a//b.ts"]],
    ["trailing slash", ["a/"]],
    ["NUL", ["a\u0000.ts"]],
    ["control char", ["a\u001f.ts"]],
    ["DEL", ["a\u007f.ts"]],
    ["backslash", ["a\\b.ts"]],
    ["NFD (not NFC)", ["cafe\u0301.ts"]],
    ["C1 control", ["a\u0085.ts"]],
    ["bidi override", ["a\u202e.ts"]],
    ["bidi isolate", ["a\u2066.ts"]],
    ["BOM", ["\ufeffa.ts"]],
    ["zero-width space", ["a\u200b.ts"]],
    ["drive letter", ["C:/x.ts"]],
    ["lone surrogate", ["a\ud800.ts"]],
    ["over the UTF-8 byte cap", ["\u00e9".repeat(600)]],
    ["case-insensitive collision", ["A.ts", "a.ts"]],
    ["exact duplicate", ["a.ts", "a.ts"]],
  ];
  it.each(bad)("rejects %s in a request", (_n, paths) => {
    expect(parseSwToOffscreen(req(...paths)).ok).toBe(false);
  });
  it.each(bad)("rejects %s in returned shards", (_n, paths) => {
    expect(parseOffscreenToSw(res(...paths)).ok).toBe(false);
  });
  it("accepts NFC non-ASCII and nested paths", () => {
    expect(parseSwToOffscreen(req("src/caf\u00e9/a.ts", "src/b.ts")).ok).toBe(true);
  });
});

describe("byte arrays, getters and key bounds", () => {
  it("rejects a SharedArrayBuffer-backed array", () => {
    const sab = new Uint8Array(new SharedArrayBuffer(4));
    expect(parseSwToOffscreen(analyze({ files: { kind: "bytes", entries: [{ path: "a.ts", bytes: sab }] } })).ok).toBe(
      false,
    );
  });
  it("reads each entry property once (a getter cannot swap the value after the check)", () => {
    let reads = 0;
    const entry = {
      get path(): string {
        reads += 1;
        return reads === 1 ? "a.ts" : "../evil";
      },
      bytes: new Uint8Array(1),
    };
    const r = parseSwToOffscreen(analyze({ files: { kind: "bytes", entries: [entry] } }));
    expect(
      r.ok && r.value.type === "analyze" && r.value.files.kind === "bytes" ? r.value.files.entries[0]?.path : "",
    ).toBe("a.ts");
    expect(reads).toBe(1);
  });
  it("rejects over-long analyzer id and version", () => {
    const long = "x".repeat(LIMITS.maxKeyField + 1);
    expect(parseSwToOffscreen(analyze({ key: { ...key(), analyzer: { id: long, version: "1" } } })).ok).toBe(false);
    expect(parseSwToOffscreen(analyze({ key: { ...key(), analyzer: { id: "ts", version: long } } })).ok).toBe(false);
  });
  it("rejects an empty complete verdict (indexed 0, no shards)", () => {
    const empty = { status: "complete", shards: [], coverage: { indexed: 0, skipped: 0 } };
    expect(parseOffscreenToSw(reply("result", { verdict: empty })).ok).toBe(false);
  });
  it("rejects a class-instance message even with the right fields", () => {
    class Msg {
      channel = CHANNEL;
      v = PROTOCOL_VERSION;
      type = "cancel";
      id = ID;
    }
    expect(parseSwToOffscreen(new Msg()).ok).toBe(false);
    class Ack extends Msg {
      override type = "cancel-ack";
    }
    expect(parseOffscreenToSw(new Ack()).ok).toBe(false);
    expect(peekId(new Msg())).toBeNull();
  });
});

describe("hardening pins", () => {
  it("mirrors the extractor's hidden-character and drive-letter rules", () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, "../snapshot/extract.ts"), "utf8");
    const own = fs.readFileSync(path.join(import.meta.dirname, "../pathSafety.ts"), "utf8");
    const fmt = /const FORMAT_CHARS = \/\[([^\]]*)\]\//.exec(src)?.[1] ?? "";
    expect(fmt).not.toBe("");
    // Every extractor hidden-character range is also refused here (this file only adds the bidi embedding/isolate controls).
    for (const range of fmt.match(/\\u[0-9a-f]{4}(?:-\\u[0-9a-f]{4})?/g) ?? []) expect(own).toContain(range);
    expect(/const DRIVE_LETTER = (\/.*\/);/.exec(src)?.[1]).toBe(/const DRIVE_LETTER = (\/.*\/);/.exec(own)?.[1]);
  });
  it("rejects a nested class instance that has exactly the right own keys", () => {
    class Entry {
      path = "a.ts";
      bytes = new Uint8Array(1);
    }
    expect(parseSwToOffscreen(analyze({ files: { kind: "bytes", entries: [new Entry()] } })).ok).toBe(false);
    class Cov {
      indexed = 1;
      skipped = 0;
    }
    expect(parseOffscreenToSw(reply("result", { verdict: { ...complete, coverage: new Cov() } })).ok).toBe(false);
  });
  it("rejects a complete verdict that indexed files but carries no shards", () => {
    const v = { status: "complete", shards: [], coverage: { indexed: 3, skipped: 0 } };
    expect(parseOffscreenToSw(reply("result", { verdict: v })).ok).toBe(false);
  });
  it("rejects a service-worker sender with the right id and url but a tab", () => {
    expect(senderIsServiceWorker({ id: RUNTIME_ID, url: SW_URL, tab: { id: 1 } }, RUNTIME_ID, SW_URL)).toBe(false);
  });
});

describe("the partial verdict's serving tag (ADR-0016 section 6.1)", () => {
  const tagged = (over: Record<string, unknown> = {}): Record<string, unknown> =>
    reply("result", { verdict: { ...complete, status: "partial", reasons: ["index-partial"], serving: 1, ...over } });

  it("accepts serving 1 on an index-partial verdict and keeps it on the parsed value", () => {
    const r = parseOffscreenToSw(tagged());
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.value as { verdict: unknown }).verdict).toMatchObject({ status: "partial", serving: 1 });
  });

  it("a partial verdict without the tag parses with no serving key", () => {
    const r = parseOffscreenToSw(
      reply("result", { verdict: { ...complete, status: "partial", reasons: ["index-partial"] } }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.value as { verdict: object }).verdict).not.toHaveProperty("serving");
  });

  it.each([
    ["0", { serving: 0 }],
    ["2", { serving: 2 }],
    ["-1", { serving: -1 }],
    ["1.5", { serving: 1.5 }],
    ["the string 1", { serving: "1" }],
    ["true", { serving: true }],
    ["null", { serving: null }],
    ["undefined", { serving: undefined }],
    ["an array", { serving: [1] }],
    ["an object", { serving: { v: 1 } }],
    ["NaN", { serving: Number.NaN }],
  ])("rejects serving %s", (_n, over) => {
    expect(parseOffscreenToSw(tagged(over)).ok).toBe(false);
  });

  it.each([
    ["input-incomplete", ["input-incomplete"]],
    ["index-partial and input-incomplete", ["index-partial", "input-incomplete"]],
    ["files-skipped", ["files-skipped"]],
    ["index-partial and files-skipped", ["index-partial", "files-skipped"]],
  ])("rejects serving with reasons %s: an eligible build is index-partial only", (_n, reasons) => {
    expect(parseOffscreenToSw(tagged({ reasons })).ok).toBe(false);
  });

  it("rejects serving on a build that skipped a file", () => {
    expect(parseOffscreenToSw(tagged({ coverage: { indexed: 1, skipped: 1 } })).ok).toBe(false);
  });

  it("rejects serving on a complete verdict and on an unavailable one", () => {
    expect(parseOffscreenToSw(reply("result", { verdict: { ...complete, serving: 1 } })).ok).toBe(false);
    expect(
      parseOffscreenToSw(reply("result", { verdict: { status: "unavailable", reason: "analyzer-error", serving: 1 } }))
        .ok,
    ).toBe(false);
  });

  it("still rejects unknown extra keys on a partial verdict", () => {
    expect(parseOffscreenToSw(tagged({ tierA: true })).ok).toBe(false);
  });
});
