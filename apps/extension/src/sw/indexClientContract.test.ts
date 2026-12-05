import { describe, expect, it } from "vitest";
import {
  parseCancelReply as clientCancel,
  parseStartReply as clientStart,
  parseStatusReply as clientStatus,
  createIndexClient,
  type IndexRequest,
} from "../lazy/indexClient";
import { FAILURES } from "../messages";
import { handleIndexMessage, type IndexDeps } from "./indexJobs";
import {
  ACTIVE_PHASES,
  type JobStatus,
  parseCancelReply,
  parseIndexReply,
  parseStatusReply,
  TERMINAL_PHASES,
} from "./indexMessages";
import { cancelled, createIndexJobs, failed, type JobControl } from "./indexRegistry";

// The index client (lazy/indexClient.ts) restates the worker's wire shapes instead of importing them, so that the lazy chunk holds no
// worker code. This file is the guard: it lives outside lazy/ and imports both sides. (1) A corpus of valid and mutated replies must be
// accepted by the client exactly when the real parser accepts it. (2) The client is driven by the REAL handler and registry.

const J = "00000000-0000-4000-8000-000000000001";
const SHA = "a".repeat(40);
const PAGE = "https://github.com/o/r/blob/main/a.py";
const ID = "ext-id";
const sender = { id: ID, url: PAGE, frameId: 0, tab: { id: 1 } };
const ack = (outcome: string) => ({ ok: true, status: "cancel", jobId: J, outcome });
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const without = (o: Record<string, unknown>, k: string) =>
  Object.fromEntries(Object.entries(o).filter(([n]) => n !== k));
function mutations(base: Record<string, unknown>): unknown[] {
  const out: unknown[] = [base, { ...base, extra: 1 }];
  for (const k of Object.keys(base)) {
    out.push(without(base, k));
    for (const v of [null, "", "x", -1, -0, 1.5, 2 ** 31, true, []]) out.push({ ...base, [k]: v });
  }
  out.push({ ...base, jobId: J.toUpperCase() }, { ...base, sha: SHA.toUpperCase() });
  return out;
}
const mismatch = (corpus: unknown[], client: (x: unknown) => unknown, real: (x: unknown) => unknown): string[] =>
  corpus.filter((r) => (client(r) !== null) !== (real(r) !== null)).map((r) => JSON.stringify(r));

describe("the client accepts exactly what the real parsers accept", () => {
  it("start replies, including every refusal the worker can send", () => {
    const bases: Record<string, unknown>[] = [{ ok: true, status: "started", jobId: J, sha: SHA, path: "a.py" }];
    for (const reason of [...FAILURES, "busy", "nope"]) bases.push({ ok: false, reason });
    const corpus = bases.flatMap(mutations);
    expect(mismatch(corpus, clientStart, parseIndexReply)).toEqual([]);
    expect(corpus.filter((r) => parseIndexReply(r) !== null).length).toBeGreaterThan(8);
  });

  it("status replies for every phase and unit pair, counts, partial coverage and failure reasons", () => {
    const extras: Record<string, unknown>[] = [
      {},
      { done: 1 },
      { done: 1, total: 2 },
      { done: 3, total: 2 },
      { indexed: 1, skipped: 2 },
      { reason: "load-failed" },
    ];
    const bases: Record<string, unknown>[] = [
      { ok: true, status: "unknown", jobId: J },
      { ok: false, reason: "forbidden" },
      { ok: false, reason: "bad-href" },
      { ok: false, reason: "stale" },
    ];
    for (const phase of [...ACTIVE_PHASES, ...TERMINAL_PHASES])
      for (const unit of ["bytes", "entries", "files", "none"])
        for (const e of extras) bases.push({ ok: true, status: "job", jobId: J, phase, unit, ...e });
    const corpus = bases.flatMap(mutations);
    expect(mismatch(corpus, clientStatus, parseStatusReply)).toEqual([]);
    expect(corpus.filter((r) => parseStatusReply(r) !== null).length).toBeGreaterThan(50);
  });

  it("cancel replies", () => {
    const bases: Record<string, unknown>[] = [
      ...["acked", "not-running", "ack-timeout", "other"].map((outcome) => ({
        ok: true,
        status: "cancel",
        jobId: J,
        outcome,
      })),
      { ok: false, reason: "forbidden" },
      { ok: false, reason: "bad-href" },
      { ok: false, reason: "busy" },
    ];
    const corpus = bases.flatMap(mutations);
    expect(mismatch(corpus, clientCancel, parseCancelReply)).toEqual([]);
    expect(corpus.filter((r) => parseCancelReply(r) !== null).length).toBeGreaterThan(3);
  });
});

describe("the start path: the client accepts iff the worker's parser accepts and the echo is exact", () => {
  const BASE = `https://github.com/o/r/blob/${SHA}/`;
  const BRANCH = "https://github.com/o/r/blob/main/";
  // [page href, reply path, the worker's parser accepts the path, the echo is exact]
  const rows: [string, string, boolean, boolean][] = [
    [`${BASE}a/b.py`, "a/b.py", true, true],
    [`${BASE}a%20b.py`, "a b.py", true, true],
    [`${BASE}a/b.py`, "b.py", true, false], // suffix only
    [`${BASE}x/a/b`, "a/b", true, false],
    [`${BASE}a/b.py`, "x/a/b.py", true, false],
    [`${BASE}a%2Fb.py`, "a/b.py", true, false], // an encoded separator is not a path
    [`${BASE}a/b.py`, "a/../b.py", false, false],
    [`${BASE}a/b.py`, "./a/b.py", false, false],
    [`${BASE}a/b.py`, "a//b.py", false, false],
    [`${BASE}a/b.py`, "a\\b.py", false, false],
    [`${BASE}a/b.py`, "/a/b.py", false, false],
    [`${BASE}a/b.py`, "a/\u0001b.py", false, false],
    [`${BASE}a/b.py`, "C:a.py", false, false],
    [`${BASE}%65%CC%81.py`, "e\u0301.py", false, false], // not NFC
    [`${BASE}${"a".repeat(1025)}`, "a".repeat(1025), false, false],
    [`${BRANCH}a/b.py`, "a/b.py", true, true],
    [`${BRANCH}a/b.py`, "b.py", true, true], // a branch with a slash: only the worker can split it
    [`${BRANCH}a.py`, "main/a.py", true, false], // the ref segment is not part of the path
    [`${BRANCH}a.py`, "b.py", true, false],
  ];
  it.each(rows)("%s with reply path %j", async (href, path, wire, exact) => {
    const reply = { ok: true, status: "started", jobId: J, sha: SHA, path };
    expect(parseIndexReply(reply) !== null).toBe(wire);
    expect(clientStart(reply) !== null).toBe(wire);
    const sent: unknown[] = [];
    const client = createIndexClient({
      port: {
        sendMessage: async (m: IndexRequest) => {
          sent.push(m);
          return m.kind === "index" ? reply : ack("acked");
        },
      },
    });
    expect((await client.start({ href, observed: SHA })).status).toBe(wire && exact ? "running" : "unavailable");
  });
});

function rig() {
  const jobs = createIndexJobs({ schedule: () => () => undefined });
  const deps = { runtimeId: ID, jobs, tips: { arrive: () => 0 } } as unknown as IndexDeps;
  const h = {
    control: undefined as JobControl | undefined,
    finish: (_s: JobStatus): void => undefined,
  };
  const startJob = () =>
    jobs.start(1, (c) => {
      h.control = c;
      return new Promise<JobStatus>((resolve) => {
        h.finish = resolve;
        c.signal.addEventListener("abort", () => resolve(cancelled), { once: true });
      });
    });
  const port = {
    sendMessage: async (m: IndexRequest): Promise<unknown> => {
      if (m.kind !== "index") return handleIndexMessage(deps, m, sender as never);
      // What the handler replies after a successful resolution (it runs this exact parser on its own reply).
      return parseIndexReply({ ok: true, status: "started", jobId: startJob(), sha: m.observed, path: "a.py" });
    },
  };
  const client = createIndexClient({ port });
  const say = (m: unknown, s: unknown = sender) => handleIndexMessage(deps, m, s as never);
  const set = (s: JobStatus) => (h.control as JobControl).set(s);
  return { jobs, client, h, say, set, startJob };
}
const START = { href: PAGE, observed: SHA };

describe("the client against the real handler and registry", () => {
  it("shows real progress for each phase, then a complete job", async () => {
    const { client, h, set } = rig();
    expect((await client.start(START)).status).toBe("running");
    set({ phase: "downloading", unit: "bytes", done: 5, total: 10 });
    expect(await client.poll()).toEqual({
      status: "running",
      phase: "downloading",
      unit: "bytes",
      done: 5,
      total: 10,
      percent: 50,
    });
    set({ phase: "extracting", unit: "none" });
    expect(await client.poll()).toEqual({ status: "running", phase: "extracting", unit: "none" });
    set({ phase: "indexing", unit: "files", total: 7 }); // the worker has a total and no done yet
    expect(await client.poll()).toEqual({ status: "running", phase: "indexing", unit: "files", total: 7 });
    set({ phase: "indexing", unit: "none" }); // Python
    expect(await client.poll()).toEqual({ status: "running", phase: "indexing", unit: "none" });
    h.finish({ phase: "complete", unit: "none", indexed: 7, skipped: 0 });
    await flush();
    expect(await client.poll()).toEqual({ status: "completed", partial: false });
  });

  it.each([
    [{ phase: "partial", unit: "none", indexed: 5, skipped: 2 } as JobStatus, { status: "completed", partial: true }],
    [failed("load-failed"), { status: "failed" }],
    [cancelled, { status: "cancelled" }],
  ])("a job that ends as %j is shown as %j", async (final, want) => {
    const { client, h } = rig();
    await client.start(START);
    h.finish(final);
    await flush();
    expect(await client.poll()).toEqual(want);
  });

  it("cancel is answered by the real registry and ends as cancelled", async () => {
    const { client } = rig();
    await client.start(START);
    expect((await client.cancel()).status).toBe("cancelled");
  });

  it("a job the worker no longer knows is interrupted", async () => {
    const { client, jobs } = rig();
    await client.start(START);
    jobs.onTabRemoved(1);
    await flush();
    expect((await client.poll()).status).toBe("interrupted");
  });

  it("every refusal the real handler sends before a download maps to a shown state", async () => {
    const { say, startJob } = rig();
    const shown = (r: unknown) => (clientStart(r) as { refusal?: string } | null)?.refusal;
    expect(shown(await say({ kind: "index", href: PAGE }))).toBe("needs-reload"); // identity-unverifiable
    expect(shown(await say({ kind: "index" }))).toBe("unavailable"); // bad-href
    const foreign = await say({ kind: "index", href: PAGE, observed: SHA }, { ...sender, id: "other" });
    expect(shown(foreign)).toBe("unavailable"); // forbidden
    startJob();
    expect(shown(await say({ kind: "index", href: PAGE, observed: SHA }))).toBe("busy");
  });

  it("status and cancel refusals of the real handler parse as refusals, and an unknown job echoes its id", async () => {
    const { say } = rig();
    const bad = { ...sender, url: "https://example.com/" };
    expect(clientStatus(await say({ kind: "indexStatus", jobId: J }, bad))).toEqual({ ok: false });
    expect(clientStatus(await say({ kind: "indexStatus", jobId: "nope" }))).toEqual({ ok: false });
    expect(clientCancel(await say({ kind: "indexCancel", jobId: J }, bad))).toEqual({ ok: false });
    const unknown = clientStatus(await say({ kind: "indexStatus", jobId: J }));
    expect(unknown).toEqual({ ok: true, status: "unknown", jobId: J });
    const idle = clientCancel(await say({ kind: "indexCancel", jobId: J }));
    expect(idle).toEqual({ ok: true, jobId: J, outcome: "not-running" });
  });
});
