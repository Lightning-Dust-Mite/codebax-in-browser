import { describe, expect, it } from "vitest";
import { MAX_COLUMN, MAX_LINE, MAX_PATH_BYTES } from "./defShard";
import { MAX_HREF } from "./messages";
import { parseGithubUrl } from "./route";
import {
  isUsagesQuery,
  MAX_USAGES_PAGE,
  parseUnhintedUsagesRequest,
  parseUsagesReply,
  parseUsagesRequest,
  USAGES_PAGE_SIZE,
} from "./usagesMessages";

const HREF = "https://github.com/o/r/blob/main/src/a.ts";
const SHA = "a".repeat(40);
const GOOD = { kind: "usages", href: HREF, observed: SHA, path: "src/a.ts", line: 3, start: 4, page: 0 };
const { observed: _hint, ...UNHINTED } = GOOD;

describe("parseUsagesRequest", () => {
  it("accepts exactly the seven-key request and returns the route the worker resolves itself", () => {
    const parsed = parseUsagesRequest(GOOD);
    expect(parsed?.request).toEqual(GOOD);
    expect(parsed?.route.owner).toBe("o");
    expect(isUsagesQuery({ kind: "usages" })).toBe(true);
    expect(isUsagesQuery({ kind: "shard" })).toBe(false);
    for (const x of [null, undefined, 1, "usages", [], [{ kind: "usages" }]]) expect(isUsagesQuery(x)).toBe(false);
  });

  it("refuses a missing key, one by one (a partial request is never accepted)", () => {
    for (const k of Object.keys(GOOD)) {
      const { [k]: _gone, ...rest } = GOOD as Record<string, unknown>;
      expect(parseUsagesRequest(rest), k).toBeNull();
    }
  });

  it("refuses extra keys, so a page cannot choose a key, analyzer or snapshot", () => {
    for (const extra of ["sha", "key", "analyzer", "snapshot"]) {
      expect(parseUsagesRequest({ ...GOOD, [extra]: "x" }), extra).toBeNull();
    }
    // all seven valid keys plus an OWN `__proto__` key (JSON.parse makes it own): only the extra key can fail it
    const { kind, href, observed, path, line, start, page } = GOOD;
    const withProto = JSON.parse(
      JSON.stringify({ kind, href, observed, path, line, start, page }).replace(/}$/, ',"__proto__":{}}'),
    );
    expect(Object.keys(withProto)).toHaveLength(8);
    expect(parseUsagesRequest(withProto)).toBeNull();
    Reflect.deleteProperty(withProto, "__proto__");
    expect(parseUsagesRequest(withProto)).not.toBeNull();
  });

  it("refuses a malformed observed hint, never treating it as absent", () => {
    for (const observed of [SHA.toUpperCase(), SHA.slice(1), `${SHA}0`, "", 5, null, undefined, ` ${SHA.slice(1)}`]) {
      expect(parseUsagesRequest({ ...GOOD, observed }), String(observed)).toBeNull();
    }
  });

  it("bounds the href at MAX_HREF: a URL that parseGithubUrl accepts is refused one character over", () => {
    // the fragment is ignored by parseGithubUrl, so only the length guard can refuse the long one
    const padded = (n: number) => `${HREF}#${"x".repeat(n - HREF.length - 1)}`;
    expect(parseGithubUrl(padded(MAX_HREF + 1))).not.toBeNull();
    expect(padded(MAX_HREF).length).toBe(MAX_HREF);
    expect(parseUsagesRequest({ ...GOOD, href: padded(MAX_HREF) })).not.toBeNull();
    expect(parseUsagesRequest({ ...GOOD, href: padded(MAX_HREF + 1) })).toBeNull();
  });

  it("refuses a bad kind, href or path (oversized, unsafe, empty, wrong type)", () => {
    const long = `${"d/".repeat(MAX_PATH_BYTES)}a.ts`;
    const cases: Record<string, unknown>[] = [
      { kind: "shard" },
      { href: "https://evil.example/o/r/blob/main/a.ts" },
      { href: `${HREF}?${"x".repeat(2100)}` },
      { href: 3 },
      { path: long },
      { path: "" },
      { path: "/etc/passwd" },
      { path: "a/../b.ts" },
      { path: "a\\b.ts" },
      { path: 7 },
    ];
    for (const c of cases) expect(parseUsagesRequest({ ...GOOD, ...c }), JSON.stringify(c).slice(0, 60)).toBeNull();
  });

  it("refuses out-of-range or non-integer line, start and page, and accepts the exact bounds", () => {
    const bad: Record<string, unknown>[] = [
      { line: 0 },
      { line: -1 },
      { line: 1.5 },
      { line: Number.NaN },
      { line: Number.POSITIVE_INFINITY },
      { line: MAX_LINE + 1 },
      { line: "3" },
      { start: -1 },
      { start: MAX_COLUMN + 1 },
      { start: 2 ** 53 },
      { start: -0 },
      { page: -0 },
      { start: null },
      { page: -1 },
      { page: MAX_USAGES_PAGE + 1 },
      { page: 0.5 },
      { page: Number.NaN },
      { page: 2 ** 31 },
    ];
    for (const c of bad) expect(parseUsagesRequest({ ...GOOD, ...c }), JSON.stringify(c)).toBeNull();
    const edge = { line: MAX_LINE, start: MAX_COLUMN, page: MAX_USAGES_PAGE };
    expect(parseUsagesRequest({ ...GOOD, ...edge })?.request).toMatchObject(edge);
    expect(parseUsagesRequest({ ...GOOD, line: 1, start: 0 })).not.toBeNull();
  });

  it("refuses non-objects", () => {
    for (const x of [null, undefined, 1, "x", [], [GOOD]]) expect(parseUsagesRequest(x)).toBeNull();
  });
});

describe("parseUnhintedUsagesRequest", () => {
  it("accepts only the six-key request that is valid in every other field", () => {
    expect(parseUnhintedUsagesRequest(UNHINTED)?.request).toEqual(UNHINTED);
    expect(parseUsagesRequest(UNHINTED)).toBeNull(); // the strict parser still needs the hint
    expect(parseUnhintedUsagesRequest(GOOD)).toBeNull(); // a hinted request is not an unhinted one
    expect(parseUnhintedUsagesRequest({ ...UNHINTED, observed: undefined })).toBeNull(); // the key is present
    expect(parseUnhintedUsagesRequest({ ...UNHINTED, line: 0 })).toBeNull();
    expect(parseUnhintedUsagesRequest({ ...UNHINTED, path: "../x" })).toBeNull();
    expect(parseUnhintedUsagesRequest({ ...UNHINTED, extra: 1 })).toBeNull();
  });
});

const row = (i = 0) => ({ path: `src/u${i}.ts`, line: i + 1, start: 2, end: 5 });
const rows = (n: number) => Array.from({ length: n }, (_, i) => row(i));
const reply = (over: Record<string, unknown> = {}) => ({
  ok: true,
  status: "usages",
  sha: SHA,
  path: "src/a.ts",
  state: "usages",
  total: 3,
  page: 0,
  rows: rows(3),
  ...over,
});

describe("parseUsagesReply", () => {
  it("accepts the three reply families and echoes sha and path", () => {
    expect(parseUsagesReply(reply())).toEqual(reply());
    expect(parseUsagesReply({ ok: true, status: "unindexed" })).toEqual({ ok: true, status: "unindexed" });
    expect(parseUsagesReply({ ok: false, reason: "stale" })).toEqual({ ok: false, reason: "stale" });
  });

  it("accepts every failure reason of the shard set except too-large", () => {
    for (const reason of [
      "bad-href",
      "forbidden",
      "identity-unverifiable",
      "stale",
      "unsupported-language",
      "rate-limited",
      "too-many-requests",
      "unavailable",
    ])
      expect(parseUsagesReply({ ok: false, reason })).toEqual({ ok: false, reason });
    for (const reason of ["too-large", "nope", 3, undefined])
      expect(parseUsagesReply({ ok: false, reason }), String(reason)).toBeNull();
  });

  it("pages the rows at USAGES_PAGE_SIZE: empty total, a full page, one more than a page, and the last page", () => {
    const at = (total: number, page: number, n: number) => parseUsagesReply(reply({ total, page, rows: rows(n) }));
    expect(USAGES_PAGE_SIZE).toBe(20);
    expect(at(0, 0, 0)).toBeNull(); // `usages` with nothing is not allowed: only `none` means no usages
    expect(parseUsagesReply(reply({ state: "partial", total: 0, rows: [] }))).not.toBeNull();
    expect(at(20, 0, 20)).not.toBeNull();
    expect(at(21, 0, 20)).not.toBeNull();
    expect(at(21, 1, 1)).not.toBeNull();
    expect(at(21, 2, 0)).not.toBeNull(); // past the end: empty
    expect(at(40, 1, 20)).not.toBeNull();
    // beyond the cap, a short page that hides rows, and rows past the end are all refused
    expect(at(25, 0, 21)).toBeNull();
    expect(at(21, 0, 19)).toBeNull();
    expect(at(21, 1, 2)).toBeNull();
    expect(at(21, 2, 1)).toBeNull();
  });

  it("accepts total 2^31-1 (a full page) and refuses 2^31", () => {
    expect(parseUsagesReply(reply({ total: 2 ** 31 - 1, rows: rows(20) }))).not.toBeNull();
  });

  it("carries rows only for usages and partial; none and unknown are empty with total 0", () => {
    expect(parseUsagesReply(reply({ state: "partial" }))).not.toBeNull();
    for (const state of ["none", "unknown"]) {
      expect(parseUsagesReply(reply({ state, total: 0, rows: [] })), state).not.toBeNull();
      expect(parseUsagesReply(reply({ state })), state).toBeNull(); // rows beside a state that says none
      expect(parseUsagesReply(reply({ state, total: 3, rows: [] })), state).toBeNull();
    }
    expect(parseUsagesReply(reply({ state: "complete" }))).toBeNull();
  });

  it("refuses a bad sha, path, count, page, row or any extra or missing key", () => {
    const bad: Record<string, unknown>[] = [
      { sha: SHA.toUpperCase() },
      { sha: "a" },
      { path: "../x" },
      { path: "" },
      { total: -1 },
      { total: 2 ** 31 },
      { total: 1.5 },
      { total: -0, state: "none", rows: [] },
      { page: -0 },
      { total: 2 ** 31, rows: rows(20) },
      { state: "usages", total: 0, rows: [] },
      { page: -1 },
      { page: MAX_USAGES_PAGE + 1 },
      { rows: "x" },
      { rows: [{ ...row(), extra: 1 }, row(1), row(2)] },
      { rows: [{ path: "a.ts", line: 0, start: 0, end: 1 }, row(1), row(2)] },
      { rows: [{ path: "a.ts", line: 1, start: -1, end: 1 }, row(1), row(2)] },
      { rows: [{ path: "a.ts", line: 1, start: 0, end: MAX_COLUMN + 1 }, row(1), row(2)] },
      { rows: [{ path: "/abs", line: 1, start: 0, end: 1 }, row(1), row(2)] },
      { rows: [{ path: "a.ts", line: 1, start: 0 }, row(1), row(2)] },
      { rows: [{ path: "a.ts", line: 1, start: 0, end: -1 }, row(1), row(2)] },
      { rows: [{ path: "a.ts", line: 1, start: 0, end: -0 }, row(1), row(2)] },
      { rows: [{ path: "a.ts", line: 1, start: -0, end: 3 }, row(1), row(2)] },
      { rows: [{ path: "a.ts", line: MAX_LINE + 1, start: 0, end: 1 }, row(1), row(2)] },
      { rows: [{ path: "a.ts", line: 1, start: MAX_COLUMN + 1, end: MAX_COLUMN + 1 }, row(1), row(2)] },
      { rows: [{ path: "a.ts", line: 1, start: 5, end: 4 }, row(1), row(2)] },
      { extra: 1 },
    ];
    for (const c of bad) expect(parseUsagesReply(reply(c)), JSON.stringify(c).slice(0, 50)).toBeNull();
    const { rows: _r, ...noRows } = reply();
    expect(parseUsagesReply(noRows)).toBeNull();
    expect(parseUsagesReply({ ok: true, status: "unindexed", extra: 1 })).toBeNull();
    expect(parseUsagesReply({ ok: false, reason: "stale", extra: 1 })).toBeNull();
    for (const x of [null, 1, "x", [], { ok: 1 }, { ok: true, status: "indexed" }])
      expect(parseUsagesReply(x)).toBeNull();
  });

  it("carries no source text: a row with any key beyond path, line, start and end is refused", () => {
    expect(parseUsagesReply(reply({ rows: [{ ...row(), text: "secret()" }, row(1), row(2)] }))).toBeNull();
  });
});
