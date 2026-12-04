import { describe, expect, it } from "vitest";
import { createGithubApi, type RateSignal } from "./githubApi";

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

  it("bypasses the HTTP cache for repoId and both matching-refs reads, never for git/commits", async () => {
    const { fetchFn, calls } = fake({ body: { id: 7, sha: SHA } });
    const api = createGithubApi({ fetchFn });
    await api.repoId("o", "r");
    await api.matchingHeads("o", "r", "main");
    await api.matchingTags("o", "r", "v1");
    await api.isCommit("o", "r", SHA);
    expect(calls.map((c) => c.url.replace("https://api.github.com", "").replace(/\?.*/, ""))).toEqual([
      "/repos/o/r",
      "/repositories/7/git/matching-refs/heads/main",
      "/repositories/7/git/matching-refs/tags/v1",
      "/repositories/7/git/commits/" + SHA,
    ]);
    expect(calls.slice(0, 3).map((c) => c.init?.cache)).toEqual(["no-store", "no-store", "no-store"]);
    expect(calls[3]?.init?.cache).toBeUndefined();
    expect(calls[3]?.init).not.toHaveProperty("cache");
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
    const { fetchFn, calls } = fake({ body: [ref("heads", "fe at/x"), ref("heads", "fe at", SHA2)] });
    const r = await createGithubApi({ fetchFn }).matchingHeads("o", "r", "fe at");
    expect(calls[0]?.url).toBe("https://api.github.com/repos/o/r/git/matching-refs/heads/fe%20at?per_page=100");
    expect(r).toEqual({
      ok: true,
      value: {
        heads: [
          { name: "fe at/x", sha: SHA },
          { name: "fe at", sha: SHA2 },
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

describe("repository pinning", () => {
  it("sends every call after repoId to /repositories/<id>, so a rename cannot mix repositories", async () => {
    const calls: string[] = [];
    const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      calls.push(url);
      const body = url.endsWith("/repos/o/r")
        ? { id: 99 }
        : url.includes("/git/commits/")
          ? { sha: SHA }
          : [ref("heads", "main")];
      const res = new Response(JSON.stringify(body));
      Object.defineProperty(res, "url", { value: url });
      return res;
    }) as typeof fetch;
    const api = createGithubApi({ fetchFn });
    expect(await api.repoId("o", "r")).toEqual({ ok: true, value: 99 });
    await api.matchingHeads("o", "r", "main");
    await api.matchingTags("o", "r", "main");
    await api.isCommit("o", "r", SHA);
    expect(calls.slice(-3)).toEqual([
      "https://api.github.com/repositories/99/git/matching-refs/heads/main?per_page=100",
      "https://api.github.com/repositories/99/git/matching-refs/tags/main?per_page=100",
      `https://api.github.com/repositories/99/git/commits/${SHA}`,
    ]);
  });

  it("does not leak a pinned id to a different repository", async () => {
    const { fetchFn, calls } = fake({ body: { id: 5 } });
    const api = createGithubApi({ fetchFn });
    await api.repoId("o", "r");
    await api.isCommit("o", "other", SHA);
    expect(calls.at(-1)?.url).toBe(`https://api.github.com/repos/o/other/git/commits/${SHA}`);
  });
});

describe("pin", () => {
  it("sends the calls after it to /repositories/<id> without any request of its own, for that repository only", async () => {
    const { fetchFn, calls } = fake({ body: [] });
    const api = createGithubApi({ fetchFn });
    api.pin("O", "R", 55);
    expect(calls).toHaveLength(0);
    await api.matchingHeads("o", "r", "main"); // owner and repo are matched case-insensitively, like repoId
    await api.matchingHeads("o", "other", "main");
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.github.com/repositories/55/git/matching-refs/heads/main?per_page=100",
      "https://api.github.com/repos/o/other/git/matching-refs/heads/main?per_page=100",
    ]);
  });

  it.each([[0], [-3], [1.5], [Number.NaN], [Number.MAX_SAFE_INTEGER + 1]])(
    "ignores the id %s and keeps addressing the repository by name",
    async (id) => {
      const { fetchFn, calls } = fake({ body: [] });
      const api = createGithubApi({ fetchFn });
      api.pin("o", "r", id);
      await api.matchingHeads("o", "r", "main");
      expect(calls.map((c) => c.url)).toEqual([
        "https://api.github.com/repos/o/r/git/matching-refs/heads/main?per_page=100",
      ]);
    },
  );

  it("ignores an invalid owner or repository name", async () => {
    const { fetchFn, calls } = fake({ body: [] });
    const api = createGithubApi({ fetchFn });
    api.pin("../x", "r", 5);
    expect(await api.matchingHeads("../x", "r", "main")).toEqual({ ok: false, reason: "error" });
    expect(calls).toHaveLength(0);
  });
});

describe("prefix and entries", () => {
  it.each([["."], [".."], [""]])("refuses the prefix %j without a request", async (prefix) => {
    const { fetchFn, calls } = fake({ body: [] });
    expect(await createGithubApi({ fetchFn }).matchingHeads("o", "r", prefix)).toEqual({ ok: false, reason: "error" });
    expect(calls).toHaveLength(0);
  });
  it("fails closed on a ref that does not start with the requested prefix", async () => {
    const r = await createGithubApi(fake({ body: [ref("heads", "other")] })).matchingHeads("o", "r", "main");
    expect(r).toEqual({ ok: false, reason: "error" });
  });
  it("reports more than a page as incomplete and keeps annotated-tag objects", async () => {
    const many = Array.from({ length: 101 }, (_, i) => ref("heads", `a${i}`));
    expect(await createGithubApi(fake({ body: many })).matchingHeads("o", "r", "a")).toMatchObject({
      ok: true,
      value: { complete: false },
    });
    const annotated = [{ ref: "refs/tags/v1", object: { sha: SHA2, type: "tag" } }];
    expect(await createGithubApi(fake({ body: annotated })).matchingTags("o", "r", "v1")).toEqual({
      ok: true,
      value: { heads: [{ name: "v1", sha: SHA2 }], complete: true },
    });
  });
  it("asks the commit endpoint of the repository for isCommit", async () => {
    const { fetchFn, calls } = fake({ body: { sha: SHA } });
    await createGithubApi({ fetchFn }).isCommit("o", "r", SHA);
    expect(calls[0]?.url).toBe(`https://api.github.com/repos/o/r/git/commits/${SHA}`);
  });
});

describe("rate signals", () => {
  async function signalsOf(init: Parameters<typeof fake>[0]): Promise<RateSignal[]> {
    const got: RateSignal[] = [];
    const { fetchFn } = fake(init);
    await createGithubApi({ fetchFn, onRateSignal: (s) => void got.push(s) }).matchingHeads("o", "r", "main");
    return got;
  }

  it("reports what a response says as numbers: remaining, reset in epoch milliseconds, retry-after in milliseconds", async () => {
    expect(
      await signalsOf({
        body: [],
        headers: { "x-ratelimit-remaining": "58", "x-ratelimit-reset": "1700000000", "retry-after": "7" },
      }),
    ).toEqual([{ limited: false, remaining: 58, resetAtMs: 1_700_000_000_000, retryAfterMs: 7000 }]);
  });

  it("marks exactly the answers the adapter treats as rate-limited", async () => {
    expect(await signalsOf({ status: 429 })).toEqual([{ limited: true }]);
    expect(
      await signalsOf({ status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1700000000" } }),
    ).toEqual([{ limited: true, remaining: 0, resetAtMs: 1_700_000_000_000 }]);
    expect(await signalsOf({ status: 403, headers: { "retry-after": "30" } })).toEqual([
      { limited: true, retryAfterMs: 30_000 },
    ]);
    expect(await signalsOf({ status: 403 })).toEqual([{ limited: false }]); // a plain 403 is not a rate limit
    expect(await signalsOf({ status: 404 })).toEqual([{ limited: false }]); // reported before the status is interpreted
  });

  it("drops every header that is not a plain decimal number, and passes on no text", async () => {
    const [signal] = await signalsOf({
      body: [],
      headers: {
        "x-ratelimit-remaining": "12345678901",
        "x-ratelimit-reset": "-5",
        "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT",
      },
    });
    expect(signal).toEqual({ limited: false });
    for (const v of Object.values(signal ?? {})) expect(typeof v === "boolean" || typeof v === "number").toBe(true);
  });

  it("reports nothing for a failed fetch or a response from outside api.github.com", async () => {
    const got: RateSignal[] = [];
    const onRateSignal = (s: RateSignal): void => void got.push(s);
    await createGithubApi({ fetchFn: fake({ reject: true }).fetchFn, onRateSignal }).repoId("o", "r");
    await createGithubApi({ fetchFn: fake({ url: "https://evil.example/x" }).fetchFn, onRateSignal }).repoId("o", "r");
    expect(got).toEqual([]);
  });
});
