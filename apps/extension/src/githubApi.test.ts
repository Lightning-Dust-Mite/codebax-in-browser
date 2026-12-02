import { describe, expect, it } from "vitest";
import { createGithubApi } from "./githubApi";

const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);

type Call = { url: string; init: RequestInit | undefined };

function fake(init: {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  url?: string | null;
  reject?: boolean;
}) {
  const calls: Call[] = [];
  const fetchFn = (async (input: Parameters<typeof fetch>[0], reqInit?: RequestInit) => {
    calls.push({ url: String(input), init: reqInit });
    if (init.reject === true) throw new TypeError("network down");
    const text = typeof init.body === "string" ? init.body : JSON.stringify(init.body ?? {});
    const res = new Response(text, { status: init.status ?? 200, headers: init.headers ?? {} });
    Object.defineProperty(res, "url", { value: init.url === undefined ? String(input) : (init.url ?? "") });
    return res;
  }) as typeof fetch;
  return { fetchFn, calls };
}

const ref = (kind: string, name: string, sha = SHA) => ({
  ref: `refs/${kind}/${name}`,
  object: { sha, type: "commit" },
});

describe("request shape", () => {
  it("is a credential-free, referrer-free GET to api.github.com", async () => {
    const { fetchFn, calls } = fake({ body: { id: 7 } });
    await createGithubApi({ fetchFn }).repoId("octo", "repo.js");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.github.com/repos/octo/repo.js");
    expect(calls[0]?.init).toMatchObject({ method: "GET", credentials: "omit", referrerPolicy: "no-referrer" });
  });

  it("passes the abort signal on", async () => {
    const { fetchFn, calls } = fake({ body: { id: 7 } });
    const signal = new AbortController().signal;
    await createGithubApi({ fetchFn, signal }).repoId("o", "r");
    expect(calls[0]?.init?.signal).toBe(signal);
  });

  it.each([
    ["../x", "r"],
    ["o", "a/b"],
    ["o", ".."],
    ["", "r"],
    ["o", "r?x=1"],
  ])("refuses owner/repo %j/%j without a request", async (owner, repo) => {
    const { fetchFn, calls } = fake({ body: { id: 7 } });
    const api = createGithubApi({ fetchFn });
    expect(await api.repoId(owner, repo)).toEqual({ ok: false, reason: "error" });
    expect(await api.matchingHeads(owner, repo, "main")).toEqual({ ok: false, reason: "error" });
    expect(calls).toHaveLength(0);
  });
});

describe("repoId", () => {
  it("returns the numeric id", async () => {
    expect(await createGithubApi(fake({ body: { id: 42 } })).repoId("o", "r")).toEqual({ ok: true, value: 42 });
  });
  it.each([[{ id: "42" }], [{ id: 0 }], [{ id: 1.5 }], [{}], [null], ["x"]])(
    "rejects the id shape %j",
    async (body) => {
      expect(await createGithubApi(fake({ body })).repoId("o", "r")).toEqual({ ok: false, reason: "error" });
    },
  );
});

describe("isCommit", () => {
  it("is true only when the answer names the same sha", async () => {
    expect(await createGithubApi(fake({ body: { sha: SHA } })).isCommit("o", "r", SHA)).toEqual({
      ok: true,
      value: true,
    });
    expect(await createGithubApi(fake({ body: { sha: SHA2 } })).isCommit("o", "r", SHA)).toEqual({
      ok: false,
      reason: "error",
    });
  });
  it("is false on 404 and for a non-sha without asking", async () => {
    expect(await createGithubApi(fake({ status: 404 })).isCommit("o", "r", SHA)).toEqual({ ok: true, value: false });
    const { fetchFn, calls } = fake({ body: {} });
    expect(await createGithubApi({ fetchFn }).isCommit("o", "r", "main")).toEqual({ ok: true, value: false });
    expect(calls).toHaveLength(0);
  });
});

describe("matching refs", () => {
  it("strips the ref prefix and encodes the query prefix", async () => {
    const { fetchFn, calls } = fake({ body: [ref("heads", "feat/x"), ref("heads", "feat", SHA2)] });
    const r = await createGithubApi({ fetchFn }).matchingHeads("o", "r", "fe at");
    expect(calls[0]?.url).toBe("https://api.github.com/repos/o/r/git/matching-refs/heads/fe%20at?per_page=100");
    expect(r).toEqual({
      ok: true,
      value: {
        heads: [
          { name: "feat/x", sha: SHA },
          { name: "feat", sha: SHA2 },
        ],
        complete: true,
      },
    });
  });
  it("reads tags from the tags namespace", async () => {
    const r = await createGithubApi(fake({ body: [ref("tags", "v1")] })).matchingTags("o", "r", "v1");
    expect(r).toEqual({ ok: true, value: { heads: [{ name: "v1", sha: SHA }], complete: true } });
  });
  it("is incomplete when a next page exists or the page is full", async () => {
    const withLink = fake({
      body: [ref("heads", "a")],
      headers: { link: '<https://api.github.com/x?page=2>; rel="next"' },
    });
    expect(await createGithubApi(withLink).matchingHeads("o", "r", "a")).toMatchObject({
      ok: true,
      value: { complete: false },
    });
    const full = fake({ body: Array.from({ length: 100 }, (_, i) => ref("heads", `a${i}`)) });
    expect(await createGithubApi(full).matchingHeads("o", "r", "a")).toMatchObject({
      ok: true,
      value: { complete: false },
    });
  });
  it("fails closed on an entry it does not understand", async () => {
    for (const bad of [
      [{ ref: "refs/heads/a", object: { sha: "short" } }],
      [{ ref: "refs/tags/a", object: { sha: SHA } }],
      [{ ref: "refs/heads/", object: { sha: SHA } }],
      [null],
      {},
    ]) {
      expect(await createGithubApi(fake({ body: bad })).matchingHeads("o", "r", "a")).toEqual({
        ok: false,
        reason: "error",
      });
    }
  });
});

describe("failures", () => {
  it("maps statuses", async () => {
    const f = (init: Parameters<typeof fake>[0]) => createGithubApi(fake(init)).repoId("o", "r");
    expect(await f({ status: 404 })).toEqual({ ok: false, reason: "not-found" });
    expect(await f({ status: 410 })).toEqual({ ok: false, reason: "not-found" });
    expect(await f({ status: 429 })).toEqual({ ok: false, reason: "rate-limited" });
    expect(await f({ status: 403, headers: { "x-ratelimit-remaining": "0" } })).toEqual({
      ok: false,
      reason: "rate-limited",
    });
    expect(await f({ status: 403, headers: { "retry-after": "30" } })).toEqual({ ok: false, reason: "rate-limited" });
    expect(await f({ status: 403 })).toEqual({ ok: false, reason: "error" });
    expect(await f({ status: 500 })).toEqual({ ok: false, reason: "error" });
  });
  it("never rejects: a network error is an error result", async () => {
    expect(await createGithubApi(fake({ reject: true })).repoId("o", "r")).toEqual({ ok: false, reason: "error" });
  });
  it("refuses a final URL off api.github.com or without one", async () => {
    for (const url of [
      "https://github.com/login",
      "https://evil.example/x",
      "http://api.github.com/x",
      "https://codeload.github.com/x",
      null,
    ]) {
      expect(await createGithubApi(fake({ body: { id: 1 }, url })).repoId("o", "r")).toEqual({
        ok: false,
        reason: "error",
      });
    }
  });
  it("refuses a non-JSON or oversized body", async () => {
    expect(await createGithubApi(fake({ body: "<html>" })).repoId("o", "r")).toEqual({ ok: false, reason: "error" });
    const huge = fake({ body: { id: 1 }, headers: { "content-length": "5000001" } });
    expect(await createGithubApi(huge).repoId("o", "r")).toEqual({ ok: false, reason: "error" });
    const streamed = fake({ body: `{"id":1,"pad":"${"x".repeat(5_000_001)}"}` });
    expect(await createGithubApi(streamed).repoId("o", "r")).toEqual({ ok: false, reason: "error" });
  });
});
