import { describe, expect, it, vi } from "vitest";
import { isOptionsJobMessage, parseOptionsJob, parseOptionsJobReply, parseOptionsJobRequest } from "../options/jobWire";
import type { JobStatus } from "./indexMessages";
import type { IndexJobs } from "./indexRegistry";
import { handleOptionsJob, isOptionsPageSender, toOptionsJob } from "./optionsJob";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const OPTIONS = `chrome-extension://${ID}/options.html`;
const READ = { kind: "optionsJob", v: 1 };
const CANCEL = { kind: "optionsJobCancel", v: 1 };

function fakeJobs(status?: JobStatus, outcome: "acked" | "not-running" | "ack-timeout" = "acked") {
  const jobs = {
    start: vi.fn(),
    busy: vi.fn(),
    status: vi.fn(),
    cancel: vi.fn(),
    onTabRemoved: vi.fn(),
    inFlight: vi.fn(),
    current: vi.fn(() => status),
    cancelCurrent: vi.fn(async () => outcome),
  };
  return jobs as typeof jobs & IndexJobs;
}
const deps = (jobs: IndexJobs) => ({ runtimeId: ID, optionsUrl: OPTIONS, jobs });
const optionsSender = { id: ID, url: OPTIONS, frameId: 0 };

describe("isOptionsPageSender", () => {
  it("accepts the options page in the top frame, with or without a tab, with or without a hash", () => {
    expect(isOptionsPageSender(optionsSender, ID, OPTIONS)).toBe(true);
    expect(isOptionsPageSender({ ...optionsSender, tab: { id: 12 } }, ID, OPTIONS)).toBe(true);
    expect(isOptionsPageSender({ ...optionsSender, url: `${OPTIONS}#limit` }, ID, OPTIONS)).toBe(true);
  });
  it.each([
    ["a foreign extension id", { ...optionsSender, id: "otherextensionidotherextensionid" }],
    [
      "our content script on a github.com frame",
      { ...optionsSender, url: "https://github.com/a/b/blob/main/x.ts", tab: { id: 3 } },
    ],
    ["a web page url", { ...optionsSender, url: "https://example.com/options.html" }],
    ["a web page path that looks like the options url", { ...optionsSender, url: `https://example.com/${OPTIONS}` }],
    ["a subframe", { ...optionsSender, frameId: 1 }],
    ["a missing frame id", { id: ID, url: OPTIONS }],
    ["a wrong path", { ...optionsSender, url: `chrome-extension://${ID}/offscreen.html` }],
    ["a query string", { ...optionsSender, url: `${OPTIONS}?x=1` }],
    ["an empty query string", { ...optionsSender, url: `${OPTIONS}?` }],
    [
      "another origin with the same path",
      { ...optionsSender, url: "chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/options.html" },
    ],
    ["a longer path", { ...optionsSender, url: `${OPTIONS}/x` }],
    ["a missing url", { id: ID, frameId: 0 }],
    ["a missing id", { url: OPTIONS, frameId: 0 }],
  ])("rejects %s", (_name, sender) => {
    expect(isOptionsPageSender(sender, ID, OPTIONS)).toBe(false);
  });
  it("rejects every sender when the runtime id or the options url is empty", () => {
    expect(isOptionsPageSender({ id: "", url: OPTIONS, frameId: 0 }, "", OPTIONS)).toBe(false);
    expect(isOptionsPageSender(optionsSender, ID, "")).toBe(false);
    expect(isOptionsPageSender({ id: ID, url: "", frameId: 0 }, ID, "")).toBe(false);
  });
});

describe("handleOptionsJob: forged senders touch nothing", () => {
  it.each([
    ["a foreign id", { ...optionsSender, id: "someoneelse" }],
    ["a github.com content script", { id: ID, url: "https://github.com/a/b", frameId: 0, tab: { id: 1 } }],
    ["a web page", { id: undefined, url: "https://example.com/options.html", frameId: 0 }],
    ["a subframe", { ...optionsSender, frameId: 2 }],
    ["a query string", { ...optionsSender, url: `${OPTIONS}?a=1` }],
    ["a missing url", { id: ID, frameId: 0 }],
  ])("%s gets forbidden for read and cancel and the registry is untouched", async (_name, sender) => {
    const jobs = fakeJobs({ phase: "indexing", unit: "files" });
    for (const m of [READ, CANCEL, { kind: "optionsJob" }, "junk"]) {
      expect(await handleOptionsJob(deps(jobs), m, sender)).toEqual({ ok: false, reason: "forbidden" });
    }
    expect(jobs.current).not.toHaveBeenCalled();
    expect(jobs.cancelCurrent).not.toHaveBeenCalled();
  });
});

describe("handleOptionsJob: the options page", () => {
  it("answers the job object only, mapped to the dashboard words, with a tab present", async () => {
    const jobs = fakeJobs({ phase: "extracting", unit: "entries", done: 2, total: 9 });
    const reply = await handleOptionsJob(deps(jobs), READ, { ...optionsSender, tab: { id: 5 } });
    expect(reply).toEqual({ ok: true, v: 1, job: { state: "indexing", unit: "entries", done: 2, total: 9 } });
  });
  it("answers null when no job is known (the page shows unknown)", async () => {
    expect(await handleOptionsJob(deps(fakeJobs()), READ, optionsSender)).toEqual({ ok: true, v: 1, job: null });
  });
  it("cancels the current job and answers the outcome", async () => {
    const jobs = fakeJobs(undefined, "ack-timeout");
    expect(await handleOptionsJob(deps(jobs), CANCEL, optionsSender)).toEqual({
      ok: true,
      v: 1,
      outcome: "ack-timeout",
    });
    expect(jobs.cancelCurrent).toHaveBeenCalledTimes(1);
  });
  it("a malformed request from the page is bad-request and starts nothing", async () => {
    const jobs = fakeJobs();
    for (const m of [
      { kind: "optionsJob", v: 2 },
      { kind: "optionsJob", v: 1, jobId: "x" },
      { kind: "optionsJob" },
      { kind: "optionsJobCancel", v: 1, extra: 1 },
    ]) {
      expect(await handleOptionsJob(deps(jobs), m, optionsSender)).toEqual({ ok: false, reason: "bad-request" });
    }
    expect(jobs.current).not.toHaveBeenCalled();
    expect(jobs.cancelCurrent).not.toHaveBeenCalled();
  });
  it("never rejects: a registry that throws answers forbidden", async () => {
    const jobs = fakeJobs();
    jobs.current.mockImplementation(() => {
      throw new Error("boom");
    });
    expect(await handleOptionsJob(deps(jobs), READ, optionsSender)).toEqual({ ok: false, reason: "forbidden" });
  });
});

describe("toOptionsJob", () => {
  it.each([
    [
      { phase: "downloading", unit: "bytes", done: 1 },
      { state: "indexing", unit: "bytes", done: 1 },
    ],
    [
      { phase: "extracting", unit: "none" },
      { state: "indexing", unit: "none" },
    ],
    [
      { phase: "indexing", unit: "files", total: 4 },
      { state: "indexing", unit: "files", total: 4 },
    ],
    [
      { phase: "complete", unit: "none", indexed: 3, skipped: 1 },
      { state: "ready", unit: "none" },
    ],
    [
      { phase: "partial", unit: "none", indexed: 3, skipped: 1 },
      { state: "partial", unit: "none" },
    ],
    [
      { phase: "cancelled", unit: "none" },
      { state: "cancelled", unit: "none" },
    ],
    [
      { phase: "failed", unit: "none", reason: "not-stored" },
      { state: "failed", unit: "none", reason: "not-stored" },
    ],
  ] as [JobStatus, unknown][])("%j maps to %j without indexed or skipped", (status, job) => {
    expect(toOptionsJob(status)).toEqual(job);
  });
  it("keeps a reason for a failed job only", () => {
    expect(toOptionsJob({ phase: "complete", unit: "none", reason: "x" })).toEqual({ state: "ready", unit: "none" });
  });
});

describe("wire parsers (failing controls)", () => {
  it("accepts exactly the two requests", () => {
    expect(parseOptionsJobRequest(READ)).toEqual(READ);
    expect(parseOptionsJobRequest(CANCEL)).toEqual(CANCEL);
  });
  it.each([
    ["a bad version", { kind: "optionsJob", v: 2 }],
    ["a string version", { kind: "optionsJob", v: "1" }],
    ["a missing version", { kind: "optionsJob" }],
    ["an extra field", { kind: "optionsJob", v: 1, x: 1 }],
    ["a job id", { kind: "optionsJobCancel", v: 1, jobId: "00000000-0000-4000-8000-000000000001" }],
    ["another kind", { kind: "indexStatus", v: 1 }],
    ["an array", [READ]],
    ["null", null],
    ["a string", "optionsJob"],
  ])("request parser rejects %s", (_n, x) => {
    expect(parseOptionsJobRequest(x)).toBeNull();
  });
  it("routes by kind even when malformed, and only for the two kinds", () => {
    expect(isOptionsJobMessage({ kind: "optionsJob", junk: 1 })).toBe(true);
    expect(isOptionsJobMessage({ kind: "optionsJobCancel" })).toBe(true);
    expect(isOptionsJobMessage({ kind: "indexStatus", jobId: "x" })).toBe(false);
    expect(isOptionsJobMessage(null)).toBe(false);
    expect(isOptionsJobMessage([])).toBe(false);
  });
  it.each([
    ["done above total", { state: "indexing", unit: "files", done: 5, total: 4 }],
    ["a count with unit none", { state: "indexing", unit: "none", done: 1 }],
    ["a unit on a finished job", { state: "ready", unit: "files" }],
    ["an unknown state", { state: "running", unit: "none" }],
    ["an unknown unit", { state: "indexing", unit: "pages" }],
    ["a repo key", { state: "ready", unit: "none", repo: "o/r" }],
    ["a path key", { state: "ready", unit: "none", path: "a/b.ts" }],
    ["a sha key", { state: "ready", unit: "none", sha: "a".repeat(40) }],
    ["a jobId key", { state: "ready", unit: "none", jobId: "x" }],
    ["indexed and skipped", { state: "ready", unit: "none", indexed: 1, skipped: 0 }],
    ["a reason on a ready job", { state: "ready", unit: "none", reason: "x" }],
    ["a hostile reason", { state: "failed", unit: "none", reason: "<img src=x onerror=alert(1)>" }],
    ["a negative count", { state: "indexing", unit: "files", done: -1 }],
    ["a fractional count", { state: "indexing", unit: "files", total: 1.5 }],
    ["an array", []],
  ])("job parser rejects %s", (_n, x) => {
    expect(parseOptionsJob(x)).toBeNull();
  });
  it("reply parser rejects extra keys, a wrong version and an unknown outcome", () => {
    expect(parseOptionsJobReply({ ok: true, v: 1, job: null })).toEqual({ ok: true, v: 1, job: null });
    expect(parseOptionsJobReply({ ok: true, v: 1, outcome: "acked" })).toEqual({ ok: true, v: 1, outcome: "acked" });
    for (const x of [
      { ok: true, v: 2, job: null },
      { ok: true, v: 1, job: null, jobId: "x" },
      { ok: true, v: 1, outcome: "done" },
      { ok: true, v: 1 },
      { ok: false, reason: "busy" },
      { ok: false, reason: "forbidden", extra: 1 },
      { ok: true, v: 1, job: { state: "ready", unit: "none", repo: "o/r" } },
    ])
      expect(parseOptionsJobReply(x)).toBeNull();
  });
});
