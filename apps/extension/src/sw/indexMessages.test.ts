import { describe, expect, it } from "vitest";
import {
  isIndexMessage,
  parseCancelReply,
  parseIndexReply,
  parseIndexRequest,
  parseJobRequest,
  parseStatusReply,
  parseUnhintedIndexRequest,
} from "./indexMessages";

const SHA = "a".repeat(40);
const HREF = "https://github.com/o/r/blob/main/src/x.ts";
const JOB = "123e4567-e89b-42d3-a456-426614174000";
const idx = (over: Record<string, unknown> = {}) => ({ kind: "index", href: HREF, observed: SHA, ...over });
const job = (over: Record<string, unknown> = {}) => ({ phase: "indexing", unit: "files", ...over });
const status = (over: Record<string, unknown> = {}) => ({ ok: true, status: "job", jobId: JOB, ...job(), ...over });

describe("index request", () => {
  it("accepts exactly {kind, href, observed} and returns the route", () => {
    const p = parseIndexRequest(idx());
    expect(p?.request).toEqual({ kind: "index", href: HREF, observed: SHA });
    expect(p?.route.owner).toBe("o");
  });

  it.each([
    ["extra key", idx({ sha: SHA })],
    ["missing observed", { kind: "index", href: HREF }],
    ["missing href", { kind: "index", observed: SHA }],
    ["wrong kind", idx({ kind: "usages" })],
    ["short observed", idx({ observed: "a".repeat(39) })],
    ["upper-case observed", idx({ observed: "A".repeat(40) })],
    ["non-string observed", idx({ observed: 1 })],
    ["non-github href", idx({ href: "https://example.com/o/r/blob/main/x.ts" })],
    ["href too long", idx({ href: `${HREF}?${"a".repeat(2100)}` })],
    ["array", [idx()]],
    ["null", null],
    ["string", "index"],
  ])("refuses %s", (_n, v) => {
    expect(parseIndexRequest(v)).toBeNull();
  });

  it("the unhinted form is exactly {kind, href}; a malformed observed is never treated as absent", () => {
    expect(parseUnhintedIndexRequest({ kind: "index", href: HREF })?.request).toEqual({ kind: "index", href: HREF });
    expect(parseUnhintedIndexRequest(idx())).toBeNull();
    expect(parseUnhintedIndexRequest({ kind: "index", href: HREF, extra: 1 })).toBeNull();
    expect(parseUnhintedIndexRequest({ kind: "index", href: "nope" })).toBeNull();
    expect(parseIndexRequest(idx({ observed: undefined }))).toBeNull();
  });
});

describe("status and cancel request", () => {
  it.each(["indexStatus", "indexCancel"])("accepts exactly {kind: %s, jobId}", (kind) => {
    expect(parseJobRequest({ kind, jobId: JOB })).toEqual({ kind, jobId: JOB });
  });

  it.each([
    ["extra key", { kind: "indexStatus", jobId: JOB, tab: 1 }],
    ["missing jobId", { kind: "indexStatus" }],
    ["index kind", { kind: "index", jobId: JOB }],
    ["upper-case id", { kind: "indexStatus", jobId: JOB.toUpperCase() }],
    ["short id", { kind: "indexCancel", jobId: JOB.slice(1) }],
    ["id with suffix", { kind: "indexCancel", jobId: `${JOB}0` }],
    ["number id", { kind: "indexCancel", jobId: 5 }],
    ["__proto__ style id", { kind: "indexCancel", jobId: "__proto__" }],
  ])("refuses %s", (_n, v) => {
    expect(parseJobRequest(v)).toBeNull();
  });

  it("isIndexMessage routes exactly the three kinds, malformed or not", () => {
    for (const kind of ["index", "indexStatus", "indexCancel"]) expect(isIndexMessage({ kind })).toBe(true);
    for (const v of [
      { kind: "shard" },
      { kind: "usages" },
      { kind: "Index" },
      {},
      null,
      "index",
      [],
      { kind: ["index"] },
    ])
      expect(isIndexMessage(v)).toBe(false);
  });
});

describe("index reply", () => {
  const started = { ok: true, status: "started", jobId: JOB, sha: SHA, path: "src/x.ts" };

  it("accepts the started echo and every failure reason, including busy", () => {
    expect(parseIndexReply(started)).toEqual(started);
    for (const reason of [
      "bad-href",
      "forbidden",
      "identity-unverifiable",
      "stale",
      "unsupported-language",
      "rate-limited",
      "too-many-requests",
      "unavailable",
      "busy",
    ])
      expect(parseIndexReply({ ok: false, reason })).toEqual({ ok: false, reason });
  });

  it.each([
    ["too-large reason", { ok: false, reason: "too-large" }],
    ["unknown reason", { ok: false, reason: "nope" }],
    ["failure with extra key", { ok: false, reason: "busy", jobId: JOB }],
    ["started with extra key", { ...started, extra: 1 }],
    ["started without sha", { ok: true, status: "started", jobId: JOB, path: "src/x.ts" }],
    ["bad job id", { ...started, jobId: "x" }],
    ["bad sha", { ...started, sha: "A".repeat(40) }],
    ["unsafe path", { ...started, path: "../x" }],
    ["other status", { ...started, status: "unindexed" }],
    ["ok not boolean", { ...started, ok: 1 }],
    ["array", []],
  ])("refuses %s", (_n, v) => {
    expect(parseIndexReply(v)).toBeNull();
  });
});

describe("status reply", () => {
  it("accepts each phase with its units and measured counts", () => {
    for (const v of [
      status(),
      status({ total: 12 }), // total without done: files kept is known, k is not yet
      status({ done: 3, total: 12 }),
      status({ done: 12, total: 12 }),
      status({ phase: "downloading", unit: "bytes", done: 100 }), // no Content-Length: no total
      status({ phase: "downloading", unit: "bytes", done: 100, total: 1000 }),
      status({ phase: "downloading", unit: "none" }),
      status({ phase: "extracting", unit: "entries", done: 5 }),
      status({ phase: "cancelled", unit: "none" }),
      status({ phase: "complete", unit: "none", indexed: 4, skipped: 1 }),
      status({ phase: "partial", unit: "none", indexed: 2, skipped: 0 }),
      status({ phase: "failed", unit: "none", reason: "load-failed" }),
    ])
      expect(parseStatusReply(v)).toEqual(v);
  });

  it("accepts unknown and the two sender failures, echoing the job id for unknown", () => {
    expect(parseStatusReply({ ok: true, status: "unknown", jobId: JOB })).toEqual({
      ok: true,
      status: "unknown",
      jobId: JOB,
    });
    expect(parseStatusReply({ ok: false, reason: "forbidden" })).toEqual({ ok: false, reason: "forbidden" });
    expect(parseStatusReply({ ok: false, reason: "bad-href" })).toEqual({ ok: false, reason: "bad-href" });
  });

  it.each([
    ["extra key", status({ percent: 50 })],
    [
      "percent instead of counts",
      { ok: true, status: "job", jobId: JOB, phase: "indexing", unit: "files", percent: 40 },
    ],
    ["missing unit", { ok: true, status: "job", jobId: JOB, phase: "indexing" }],
    ["missing jobId", { ok: true, status: "job", phase: "indexing", unit: "files" }],
    ["unknown with extra key", { ok: true, status: "unknown", jobId: JOB, phase: "indexing" }],
    ["unknown without jobId", { ok: true, status: "unknown" }],
    ["phase prototype key", status({ phase: "constructor" })],
    ["unknown phase", status({ phase: "queued" })],
    ["unit not allowed for phase", status({ phase: "indexing", unit: "bytes" })],
    ["download in files", status({ phase: "downloading", unit: "files" })],
    ["counts with unit none", status({ unit: "none", done: 1 })],
    ["total with unit none", status({ phase: "downloading", unit: "none", total: 1 })],
    ["done above total", status({ done: 13, total: 12 })],
    ["negative done", status({ done: -1 })],
    ["fractional done", status({ done: 1.5 })],
    ["negative zero", status({ done: -0 })],
    ["string done", status({ done: "3" })],
    ["huge total", status({ total: 2 ** 31 })],
    ["terminal with counts", status({ phase: "complete", unit: "none", total: 3 })],
    ["indexed on an active phase", status({ indexed: 1, skipped: 0 })],
    ["indexed on cancelled", status({ phase: "cancelled", unit: "none", indexed: 1, skipped: 0 })],
    ["indexed without skipped", status({ phase: "complete", unit: "none", indexed: 1 })],
    ["negative skipped", status({ phase: "partial", unit: "none", indexed: 1, skipped: -1 })],
    ["reason on complete", status({ phase: "complete", unit: "none", reason: "x" })],
    ["reason with path text", status({ phase: "failed", unit: "none", reason: "src/a.ts failed" })],
    ["reason too long", status({ phase: "failed", unit: "none", reason: `a${"b".repeat(40)}` })],
    ["bad job id", status({ jobId: "x" })],
    ["too-large failure", { ok: false, reason: "too-large" }],
    ["stale failure", { ok: false, reason: "stale" }],
    ["array", []],
  ])("refuses %s", (_n, v) => {
    expect(parseStatusReply(v)).toBeNull();
  });
});

describe("cancel reply", () => {
  it.each(["acked", "not-running", "ack-timeout"])("accepts outcome %s and echoes the job id", (outcome) => {
    const v = { ok: true, status: "cancel", jobId: JOB, outcome };
    expect(parseCancelReply(v)).toEqual(v);
  });

  it("accepts the two sender failures", () => {
    expect(parseCancelReply({ ok: false, reason: "forbidden" })).toEqual({ ok: false, reason: "forbidden" });
    expect(parseCancelReply({ ok: false, reason: "bad-href" })).toEqual({ ok: false, reason: "bad-href" });
  });

  it.each([
    ["unknown outcome", { ok: true, status: "cancel", jobId: JOB, outcome: "done" }],
    ["extra key", { ok: true, status: "cancel", jobId: JOB, outcome: "acked", ms: 3 }],
    ["missing jobId", { ok: true, status: "cancel", outcome: "acked" }],
    ["bad job id", { ok: true, status: "cancel", jobId: "x", outcome: "acked" }],
    ["wrong status", { ok: true, status: "job", jobId: JOB, outcome: "acked" }],
    ["unavailable failure", { ok: false, reason: "unavailable" }],
    ["failure with extra key", { ok: false, reason: "forbidden", jobId: JOB }],
    ["null", null],
  ])("refuses %s", (_n, v) => {
    expect(parseCancelReply(v)).toBeNull();
  });
});
