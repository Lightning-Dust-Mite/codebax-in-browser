import { describe, expect, it } from "vitest";
import type { AnalysisJob, AnalysisReply } from "./analyzer/swAnalysis";
import type { ApiResult, GithubApi, Head } from "./refResolver";
import type { Coverage, LoadOutcome } from "./snapshotLoader";
import { handleMessage, type SwDeps } from "./swHandler";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const ID = "ext-id";
const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
const sender = (url = PAGE) => ({ id: ID, url, frameId: 0, tab: {} });
const msg = (href = PAGE) => ({ kind: "defShard", href });
const coverage: Coverage = {
  complete: true,
  entries: 3,
  keptFiles: 2,
  keptBytes: 10,
  inflatedBytes: 20,
  compressedBytes: 5,
  droppedByReason: {},
  ignoredByReason: {},
  limits: { keptBytesCapped: false, inflatedCapped: false, timedOut: false },
  skipped: [],
  skippedTruncated: false,
};

const { skipped: _s, skippedTruncated: _t, ...replied } = coverage;

type Fake = { heads?: Head[]; commit?: boolean; repoId?: ApiResult<number>; throws?: boolean };
function api(f: Fake = {}): GithubApi {
  const guard = <T>(v: T): T => {
    if (f.throws === true) throw new Error("boom");
    return v;
  };
  return {
    repoId: async () => guard(f.repoId ?? { ok: true, value: 42 }),
    isCommit: async () => guard({ ok: true, value: f.commit === true }),
    matchingHeads: async (_o, _r, prefix) =>
      guard({ ok: true, value: { heads: (f.heads ?? []).filter((h) => h.name.startsWith(prefix)), complete: true } }),
    matchingTags: async () => guard({ ok: true, value: { heads: [], complete: true } }),
    pin: () => undefined,
  };
}

const analysed: AnalysisReply = { status: "complete", indexed: 2, skipped: 0, cached: true };

function deps(
  f: Fake = {},
  load?: SwDeps["load"],
  reply: AnalysisReply = analysed,
): SwDeps & { loads: string[]; jobs: AnalysisJob[] } {
  const loads: string[] = [];
  const jobs: AnalysisJob[] = [];
  return {
    jobs,
    analyze: async (job) => {
      jobs.push(job);
      return reply;
    },
    createApi: () => api(f),
    load:
      load ??
      (async (i): Promise<LoadOutcome> => {
        loads.push(`${i.owner}/${i.repo}@${i.sha}#${String(i.repoId)}`);
        return { ok: true, files: new Map(), coverage };
      }),
    runtimeId: ID,
    loads,
  };
}

describe("handleMessage", () => {
  it("resolves a branch URL to the tip commit, loads exactly that sha and returns identity and coverage only", async () => {
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] });
    const r = await handleMessage(d, msg(), sender());
    expect(r).toEqual({
      ok: true,
      identity: { repoId: 42, sha: SHA_A, path: "src/x.ts", branch: "main" },
      coverage: replied,
      analysisStatus: "complete",
      analysis: analysed,
    });
    expect(d.loads).toEqual([`o/r@${SHA_A}#42`]);
  });

  it("hands the analyzer the verified identity, the language and the loader's files and coverage", async () => {
    const files = new Map([["src/x.ts", Uint8Array.of(1)]]);
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] }, async () => ({ ok: true, files, coverage }));
    await handleMessage(d, msg(), sender());
    expect(d.jobs).toHaveLength(1);
    expect(d.jobs[0]).toMatchObject({
      identity: { repoId: 42, sha: SHA_A, owner: "o", repo: "r" },
      language: "typescript",
    });
    expect(d.jobs[0]?.files).toBe(files);
    expect(d.jobs[0]?.coverage).toBe(coverage);
  });

  it("chooses javascript for a .js file", async () => {
    const href = "https://github.com/o/r/blob/main/src/x.mjs";
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] });
    await handleMessage(d, msg(href), sender(href));
    expect(d.jobs[0]?.language).toBe("javascript");
  });

  it.each(["src/x.py", "src/x.pyi", "README.md"])(
    "answers unavailable/unsupported-language for %s without downloading or analyzing",
    async (file) => {
      const href = `https://github.com/o/r/blob/main/${file}`;
      const d = deps({ heads: [{ name: "main", sha: SHA_A }] });
      expect(await handleMessage(d, msg(href), sender(href))).toEqual({
        ok: true,
        identity: { repoId: 42, sha: SHA_A, path: file, branch: "main" },
        analysisStatus: "unavailable",
        analysis: { status: "unavailable", reason: "unsupported-language" },
      });
      expect(d.loads).toEqual([]);
      expect(d.jobs).toEqual([]);
    },
  );

  it("passes an unavailable or partial analysis through next to the coverage, never as a success", async () => {
    for (const reply of [
      { status: "unavailable", reason: "busy" },
      { status: "partial", reasons: ["input-incomplete"], indexed: 1, skipped: 0 },
    ] as AnalysisReply[]) {
      const d = deps({ heads: [{ name: "main", sha: SHA_A }] }, undefined, reply);
      expect(await handleMessage(d, msg(), sender())).toMatchObject({
        ok: true,
        analysisStatus: reply.status,
        analysis: reply,
        coverage: replied,
      });
    }
  });

  it("passes the request signal to the analysis so a cancelled request cancels it", async () => {
    const ac = new AbortController();
    const d = { ...deps({ heads: [{ name: "main", sha: SHA_A }] }), signal: ac.signal };
    await handleMessage(d, msg(), sender());
    expect(d.jobs[0]?.signal).toBe(ac.signal);
    const none = deps({ heads: [{ name: "main", sha: SHA_A }] });
    await handleMessage(none, msg(), sender());
    expect("signal" in (none.jobs[0] ?? {})).toBe(false);
  });

  it("does not analyze after a failed load", async () => {
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] }, async () => ({ ok: false, reason: "too-large" }));
    await handleMessage(d, msg(), sender());
    expect(d.jobs).toEqual([]);
  });

  it("accepts a URL-claimed sha only when the repository says it is a commit", async () => {
    const href = `https://github.com/o/r/blob/${SHA_B}/a.ts`;
    const ok = deps({ commit: true });
    expect(await handleMessage(ok, msg(href), sender(href))).toMatchObject({
      ok: true,
      identity: { sha: SHA_B, path: "a.ts" },
    });
    const no = deps({ commit: false });
    expect(await handleMessage(no, msg(href), sender(href))).toEqual({ ok: false, reason: "missing" });
    expect(no.loads).toEqual([]);
  });

  it("refuses a URL-claimed sha that is really a branch name, and a branch whose name does not fit the URL", async () => {
    const href = `https://github.com/o/r/blob/${SHA_B}/a.ts`;
    const named = deps({ commit: false, heads: [{ name: SHA_B, sha: SHA_A }] });
    expect(await handleMessage(named, msg(href), sender(href))).toEqual({ ok: false, reason: "ambiguous-ref" });
    expect(named.loads).toEqual([]);
    const other = deps({ commit: true, heads: [] });
    const claimed = `https://github.com/o/r/blob/${SHA_A}/a.ts`;
    expect(await handleMessage(other, msg(claimed), sender(claimed))).toMatchObject({
      ok: true,
      identity: { sha: SHA_A },
    });
  });

  it("passes the abort signal to the loader", async () => {
    const signal = new AbortController().signal;
    let seen: AbortSignal | undefined;
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] }, async (_i, options) => {
      seen = options?.signal;
      return { ok: true, files: new Map(), coverage };
    });
    await handleMessage({ ...d, signal }, msg(), sender());
    expect(seen).toBe(signal);
  });

  it("refuses a sender whose page is not on github.com even when href matches it", async () => {
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] });
    const evil = "https://evil.example/o/r/blob/main/src/x.ts";
    expect(await handleMessage(d, msg(evil), sender(evil))).toEqual({ ok: false, reason: "bad-request" });
    expect(d.loads).toEqual([]);
  });

  it("refuses a malformed request, one with extra fields, and one that names a SHA of its own", async () => {
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] });
    for (const bad of [
      null,
      "x",
      { kind: "defShard" },
      { ...msg(), sha: SHA_B },
      { kind: "other", href: PAGE },
      msg("https://evil.example/o/r/blob/main/a.ts"),
    ]) {
      expect(await handleMessage(d, bad, sender())).toEqual({ ok: false, reason: "bad-request" });
    }
    expect(d.loads).toEqual([]);
  });

  it("refuses a foreign sender, a subframe, a missing tab and a page that differs from the requested href", async () => {
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] });
    const cases = [
      { ...sender(), id: "other" },
      { ...sender(), frameId: 3 },
      { id: ID, url: PAGE, frameId: 0 },
      sender("https://github.com/o/other/blob/main/src/x.ts"),
    ];
    for (const s of cases) expect(await handleMessage(d, msg(), s)).toEqual({ ok: false, reason: "forbidden" });
    expect(d.loads).toEqual([]);
  });

  it("maps resolver failures and never loads a snapshot after one", async () => {
    const missing = deps({ heads: [] });
    expect(await handleMessage(missing, msg(), sender())).toEqual({ ok: false, reason: "missing" });
    const limited = deps({ repoId: { ok: false, reason: "rate-limited" } });
    expect(await handleMessage(limited, msg(), sender())).toEqual({ ok: false, reason: "rate-limited" });
    const gone = deps({ repoId: { ok: false, reason: "not-found" } });
    expect(await handleMessage(gone, msg(), sender())).toEqual({ ok: false, reason: "missing" });
    for (const d of [missing, limited, gone]) expect(d.loads).toEqual([]);
  });

  it("reports a failed load with its reason and never half an answer", async () => {
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] }, async () => ({ ok: false, reason: "too-large" }));
    expect(await handleMessage(d, msg(), sender())).toEqual({ ok: false, reason: "load-failed", detail: "too-large" });
  });

  it("reports a rate-limited snapshot download as a failed load and leaks no wait or partial answer", async () => {
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] }, async () => ({
      ok: false,
      reason: "rate-limited",
      retryAfterMs: 60_000,
    }));
    expect(await handleMessage(d, msg(), sender())).toEqual({
      ok: false,
      reason: "load-failed",
      detail: "rate-limited",
    });
    expect(d.jobs).toEqual([]);
  });

  it("never rejects: a throwing api or loader is unavailable", async () => {
    expect(await handleMessage(deps({ throws: true }), msg(), sender())).toEqual({ ok: false, reason: "unavailable" });
    const d = deps({ heads: [{ name: "main", sha: SHA_A }] }, async () => {
      throw new Error("boom");
    });
    expect(await handleMessage(d, msg(), sender())).toEqual({ ok: false, reason: "unavailable" });
  });

  it("uses a fresh api per message", async () => {
    let made = 0;
    const base = deps({ heads: [{ name: "main", sha: SHA_A }] });
    const d: SwDeps = {
      ...base,
      createApi: () => {
        made += 1;
        return api({ heads: [{ name: "main", sha: SHA_A }] });
      },
    };
    await handleMessage(d, msg(), sender());
    await handleMessage(d, msg(), sender());
    expect(made).toBe(2);
  });
});

describe("Python routing switch", () => {
  const pyHref = (file: string) => `https://github.com/o/r/blob/main/${file}`;
  const heads = { heads: [{ name: "main", sha: SHA_A }] };

  it.each(["src/x.py", "src/x.pyi"])("with the switch explicitly off, %s stops before any download", async (file) => {
    const d = { ...deps(heads), pythonEnabled: false };
    expect(await handleMessage(d, msg(pyHref(file)), sender(pyHref(file)))).toEqual({
      ok: true,
      identity: { repoId: 42, sha: SHA_A, path: file, branch: "main" },
      analysisStatus: "unavailable",
      analysis: { status: "unavailable", reason: "unsupported-language" },
    });
    expect(d.loads).toEqual([]);
    expect(d.jobs).toEqual([]);
  });

  it.each(["src/x.py", "src/x.pyi"])("with the switch on, %s is downloaded and dispatched as python", async (file) => {
    const files = new Map([[file, Uint8Array.of(1)]]);
    const d = { ...deps(heads, async () => ({ ok: true, files, coverage })), pythonEnabled: true };
    const r = await handleMessage(d, msg(pyHref(file)), sender(pyHref(file)));
    expect(r).toMatchObject({ ok: true, analysisStatus: "complete", coverage: replied });
    expect(d.jobs).toHaveLength(1);
    expect(d.jobs[0]).toMatchObject({ language: "python", identity: { repoId: 42, sha: SHA_A } });
    expect(d.jobs[0]?.files).toBe(files);
  });

  it("with the switch on, a failed load is still a refusal and nothing is analysed", async () => {
    const d = { ...deps(heads, async () => ({ ok: false, reason: "too-large" }) as LoadOutcome), pythonEnabled: true };
    expect(await handleMessage(d, msg(pyHref("src/x.py")), sender(pyHref("src/x.py")))).toMatchObject({
      ok: false,
      reason: "load-failed",
    });
    expect(d.jobs).toEqual([]);
  });

  it("with the switch on, a non-Python, non-TypeScript file is still unsupported", async () => {
    const d = { ...deps(heads), pythonEnabled: true };
    const r = await handleMessage(d, msg(pyHref("README.md")), sender(pyHref("README.md")));
    expect(r).toMatchObject({ ok: true, analysis: { status: "unavailable", reason: "unsupported-language" } });
    expect(d.loads).toEqual([]);
  });

  it("routes each file of a mixed repo by its own language, with the switch on and off", async () => {
    const on = { ...deps(heads), pythonEnabled: true };
    for (const f of ["src/a.ts", "src/b.py", "src/c.js", "src/d.pyi"])
      await handleMessage(on, msg(pyHref(f)), sender(pyHref(f)));
    expect(on.jobs.map((j) => j.language)).toEqual(["typescript", "python", "javascript", "python"]);

    const off = deps(heads);
    for (const f of ["src/a.ts", "src/b.py", "src/c.js", "src/d.pyi"])
      await handleMessage(off, msg(pyHref(f)), sender(pyHref(f)));
    expect(off.jobs.map((j) => j.language)).toEqual(["typescript", "javascript"]);
  });
});
