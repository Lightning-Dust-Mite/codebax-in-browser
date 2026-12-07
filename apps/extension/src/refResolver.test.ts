import { describe, expect, it } from "vitest";
import {
  type ApiResult,
  type GithubApi,
  type Head,
  pickLongestBranch,
  type RefFacts,
  resolveRoute,
} from "./refResolver";
import { type BlobRoute, parseGithubUrl } from "./route";
import { identifyCommit } from "./snapshot";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);

type Fake = {
  repoId?: ApiResult<number>;
  commits?: Record<string, boolean>;
  heads?: Head[];
  tags?: Head[];
  tagsResult?: ApiResult<{ heads: Head[]; complete: boolean }>;
  complete?: boolean;
  headsResult?: ApiResult<{ heads: Head[]; complete: boolean }>;
  commitResult?: ApiResult<boolean>;
};

function api(f: Fake): GithubApi {
  return {
    repoId: async () => f.repoId ?? { ok: true, value: 42 },
    isCommit: async (_o, _r, sha) => f.commitResult ?? { ok: true, value: f.commits?.[sha] === true },
    matchingHeads: async (_o, _r, prefix) =>
      f.headsResult ?? {
        ok: true,
        value: { heads: (f.heads ?? []).filter((h) => h.name.startsWith(prefix)), complete: f.complete ?? true },
      },
    matchingTags: async (_o, _r, prefix) =>
      f.tagsResult ?? {
        ok: true,
        value: { heads: (f.tags ?? []).filter((h) => h.name.startsWith(prefix)), complete: true },
      },
    pin: () => undefined,
  };
}

const route = (path: string): BlobRoute => {
  const r = parseGithubUrl(`https://github.com/o/r/blob/${path}`);
  if (r === null) throw new Error("bad test url");
  return r;
};

describe("pickLongestBranch", () => {
  const heads = [
    { name: "feature", sha: SHA_A },
    { name: "feature/x", sha: SHA_B },
    { name: "feature/x/y", sha: SHA_C },
  ];
  it("prefers the longest branch that is a path-segment prefix", () => {
    expect(pickLongestBranch("feature/x/src/a.ts", heads)?.name).toBe("feature/x");
    expect(pickLongestBranch("feature/src/a.ts", heads)?.name).toBe("feature");
    expect(pickLongestBranch("feature/x/y/a.ts", heads)?.name).toBe("feature/x/y");
  });
  it("is independent of the order the API lists the branches in", () => {
    for (const order of [[...heads].reverse(), [heads[1], heads[2], heads[0]], [heads[2], heads[0], heads[1]]]) {
      expect(pickLongestBranch("feature/x/src/a.ts", order as typeof heads)?.name).toBe("feature/x");
      expect(pickLongestBranch("feature/x/y/a.ts", order as typeof heads)?.name).toBe("feature/x/y");
    }
  });

  it("does not match a name that is only a string prefix, a whole path, or nothing", () => {
    expect(pickLongestBranch("featurex/a.ts", heads)).toBeNull();
    expect(pickLongestBranch("feature", heads)).toBeNull();
    expect(pickLongestBranch("feature/", heads)).toBeNull(); // empty remainder is not a file
    expect(pickLongestBranch("main/a.ts", heads)).toBeNull();
    expect(pickLongestBranch("a.ts", [])).toBeNull();
  });
});

describe("resolveRoute", () => {
  it("binds the longest existing branch, so the identity is the right commit (negative control: wrong branch, wrong commit)", async () => {
    const out = await resolveRoute(
      route("feature/x/src/a.ts"),
      api({
        heads: [
          { name: "feature", sha: SHA_A },
          { name: "feature/x", sha: SHA_B },
        ],
      }),
    );
    expect(out).toEqual({ ok: true, repoId: 42, resolution: { kind: "branch", name: "feature/x", sha: SHA_B } });
    if (!out.ok) throw new Error("unreachable");
    expect(identifyCommit(route("feature/x/src/a.ts"), out.resolution)).toEqual({
      ok: true,
      sha: SHA_B,
      path: "src/a.ts",
      branch: "feature/x",
    });
  });

  it("reports a missing branch as a missing resolution", async () => {
    const out = await resolveRoute(route("nope/a.ts"), api({ heads: [{ name: "main", sha: SHA_A }] }));
    expect(out).toEqual({ ok: true, repoId: 42, resolution: { kind: "missing" } });
  });

  it("accepts a SHA claim only when the repository says it is a commit", async () => {
    const r = route(`${SHA_A}/src/a.ts`);
    expect(await resolveRoute(r, api({ commits: { [SHA_A]: true } }))).toEqual({
      ok: true,
      repoId: 42,
      resolution: { kind: "commit", sha: SHA_A },
    });
    expect(await resolveRoute(r, api({ commits: {} }))).toEqual({
      ok: true,
      repoId: 42,
      resolution: { kind: "missing" },
    });
  });

  it("flags a branch named like a SHA so identifyCommit refuses it as ambiguous", async () => {
    const r = route(`${SHA_A}/src/a.ts`);
    const out = await resolveRoute(r, api({ heads: [{ name: SHA_A, sha: SHA_B }], commits: { [SHA_A]: true } }));
    if (!out.ok) throw new Error("unreachable");
    expect(out.resolution).toEqual({ kind: "branch", name: SHA_A, sha: SHA_B });
    expect(identifyCommit(r, out.resolution)).toEqual({ ok: false, reason: "ambiguous-ref" });
  });

  it("flags a branch named `<sha>/x` as ambiguous with the commit reading of the same URL", async () => {
    const r = route(`${SHA_A}/x/a.ts`);
    const out = await resolveRoute(r, api({ heads: [{ name: `${SHA_A}/x`, sha: SHA_B }], commits: { [SHA_A]: true } }));
    if (!out.ok) throw new Error("unreachable");
    expect(identifyCommit(r, out.resolution)).toEqual({ ok: false, reason: "ambiguous-ref" });
  });

  it("refuses any URL a tag could name, with or without a colliding branch (tags are unsupported in MVP1)", async () => {
    const r = route("v1/src/a.ts");
    expect(await resolveRoute(r, api({ tags: [{ name: "v1", sha: SHA_A }] }))).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    expect(
      await resolveRoute(r, api({ tags: [{ name: "v1", sha: SHA_A }], heads: [{ name: "v1", sha: SHA_B }] })),
    ).toEqual({ ok: false, reason: "ambiguous" });
    expect(await resolveRoute(route(`${SHA_A}/a.ts`), api({ tags: [{ name: SHA_A, sha: SHA_B }] }))).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    // an unrelated tag with the same first segment does not block
    expect(
      await resolveRoute(r, api({ tags: [{ name: "v1.2", sha: SHA_A }], heads: [{ name: "v1", sha: SHA_B }] })),
    ).toMatchObject({ ok: true });
  });

  it("fails closed when the tag list may be truncated or the tag query fails", async () => {
    const r = route("main/a.ts");
    const heads = [{ name: "main", sha: SHA_A }];
    expect(
      await resolveRoute(r, api({ heads, tagsResult: { ok: true, value: { heads: [], complete: false } } })),
    ).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(await resolveRoute(r, api({ heads, tagsResult: { ok: false, reason: "rate-limited" } }))).toEqual({
      ok: false,
      reason: "rate-limited",
    });
  });

  it("fails closed when the branch list may be truncated", async () => {
    const out = await resolveRoute(route("main/a.ts"), api({ heads: [{ name: "main", sha: SHA_A }], complete: false }));
    expect(out).toEqual({ ok: false, reason: "unavailable" });
  });

  it("maps API failures to typed refusals at every step", async () => {
    const r = route("main/a.ts");
    const notFound: ApiResult<never> = { ok: false, reason: "not-found" };
    const limited: ApiResult<never> = { ok: false, reason: "rate-limited" };
    const broken: ApiResult<never> = { ok: false, reason: "error" };
    expect(await resolveRoute(r, api({ repoId: notFound }))).toEqual({ ok: false, reason: "missing" });
    expect(await resolveRoute(r, api({ repoId: limited }))).toEqual({ ok: false, reason: "rate-limited" });
    expect(await resolveRoute(r, api({ headsResult: broken }))).toEqual({ ok: false, reason: "unavailable" });
    expect(await resolveRoute(r, api({ headsResult: limited }))).toEqual({ ok: false, reason: "rate-limited" });
    expect(await resolveRoute(route(`${SHA_A}/a.ts`), api({ commitResult: limited }))).toEqual({
      ok: false,
      reason: "rate-limited",
    });
  });

  it("maps a rejected API promise to unavailable instead of rejecting", async () => {
    const boom = new TypeError("Failed to fetch");
    const bad = (k: keyof GithubApi): GithubApi => ({
      ...api({ heads: [{ name: "main", sha: SHA_A }], commits: { [SHA_A]: true } }),
      [k]: async () => {
        throw boom;
      },
    });
    for (const k of ["repoId", "matchingHeads", "matchingTags"] as const) {
      expect(await resolveRoute(route("main/a.ts"), bad(k))).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(await resolveRoute(route(`${SHA_A}/a.ts`), bad("isCommit"))).toEqual({ ok: false, reason: "unavailable" });
  });

  it("maps a not-found branch list and a not-found commit check", async () => {
    expect(await resolveRoute(route("main/a.ts"), api({ headsResult: { ok: false, reason: "not-found" } }))).toEqual({
      ok: false,
      reason: "missing",
    });
    expect(await resolveRoute(route(`${SHA_A}/a.ts`), api({ commitResult: { ok: false, reason: "error" } }))).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  it("never uses a SHA from anywhere but the route: the page cannot add one", async () => {
    // a branch route carries no sha; the only SHA in the result is the repository's own answer
    const out = await resolveRoute(route("main/a.ts"), api({ heads: [{ name: "main", sha: SHA_C }] }));
    expect(out).toEqual({ ok: true, repoId: 42, resolution: { kind: "branch", name: "main", sha: SHA_C } });
  });
});

describe("resolveRoute with remembered facts", () => {
  /** Records every adapter call in order, so a skipped read is visible as a missing entry (not as a guess). */
  function logged(inner: GithubApi, log: string[]): GithubApi {
    return {
      repoId: async (o, r) => {
        log.push("repoId");
        return inner.repoId(o, r);
      },
      isCommit: async (o, r, sha) => {
        log.push("isCommit");
        return inner.isCommit(o, r, sha);
      },
      matchingHeads: async (o, r, prefix) => {
        log.push(`heads:${prefix}`);
        return inner.matchingHeads(o, r, prefix);
      },
      matchingTags: async (o, r, prefix) => {
        log.push(`tags:${prefix}`);
        return inner.matchingTags(o, r, prefix);
      },
      pin: (o, r, id) => {
        log.push(`pin:${id}`);
        inner.pin(o, r, id);
      },
    };
  }
  const MAIN_A: Fake = { heads: [{ name: "main", sha: SHA_A }], tags: [{ name: "mainline", sha: SHA_B }] };

  it("a fresh resolution reads id, branches and tags, and reports the facts to memoize once", async () => {
    const log: string[] = [];
    const learned: RefFacts[] = [];
    const out = await resolveRoute(route("main/a.ts"), logged(api(MAIN_A), log), undefined, (f) => learned.push(f));
    expect(out).toEqual({ ok: true, repoId: 42, resolution: { kind: "branch", name: "main", sha: SHA_A } });
    expect(log).toEqual(["repoId", "heads:main", "tags:main"]);
    expect(learned).toEqual([{ repoId: 42, tagNames: ["mainline"] }]);
  });

  it("asks the branch and tag lists together, but only after the repository id (the id pins both)", async () => {
    const events: string[] = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inner = api(MAIN_A);
    const slow: GithubApi = {
      ...inner,
      repoId: async () => {
        events.push("repoId:start");
        const r = await inner.repoId("o", "r");
        events.push("repoId:end");
        return r;
      },
      matchingHeads: async (o, r, p) => {
        events.push("heads:start");
        await gate;
        return inner.matchingHeads(o, r, p);
      },
      matchingTags: async (o, r, p) => {
        events.push("tags:start");
        await gate;
        return inner.matchingTags(o, r, p);
      },
    };
    const pending = resolveRoute(route("main/a.ts"), slow);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["repoId:start", "repoId:end", "heads:start", "tags:start"]);
    release?.();
    expect(await pending).toEqual({ ok: true, repoId: 42, resolution: { kind: "branch", name: "main", sha: SHA_A } });
  });

  it("judges the branch list before the tag list: a failed branch read wins over a failed tag read", async () => {
    const out = await resolveRoute(
      route("main/a.ts"),
      api({ headsResult: { ok: false, reason: "not-found" }, tagsResult: { ok: false, reason: "rate-limited" } }),
    );
    expect(out).toEqual({ ok: false, reason: "missing" });
  });

  it("known facts skip the id and tag reads, pin the adapter to the known id, and still read the branch list", async () => {
    const log: string[] = [];
    const learned: RefFacts[] = [];
    const known: RefFacts = { repoId: 7, tagNames: ["mainline"] };
    const out = await resolveRoute(route("main/a.ts"), logged(api(MAIN_A), log), known, (f) => learned.push(f));
    expect(out).toEqual({ ok: true, repoId: 7, resolution: { kind: "branch", name: "main", sha: SHA_A } });
    expect(log).toEqual(["pin:7", "heads:main"]);
    expect(learned).toEqual([]);
  });

  it("the tip is read on every resolution even with the same known facts: a moved branch is seen at once", async () => {
    const f: Fake = { heads: [{ name: "main", sha: SHA_A }] };
    const log: string[] = [];
    const known: RefFacts = { repoId: 7, tagNames: [] };
    const first = await resolveRoute(route("main/a.ts"), logged(api(f), log), known);
    f.heads = [{ name: "main", sha: SHA_B }];
    const second = await resolveRoute(route("main/a.ts"), logged(api(f), log), known);
    expect(first).toMatchObject({ resolution: { sha: SHA_A } });
    expect(second).toMatchObject({ resolution: { sha: SHA_B } });
    expect(log).toEqual(["pin:7", "heads:main", "pin:7", "heads:main"]);
  });

  it("a known tag name that could be the ref is refused as ambiguous, with no tag read", async () => {
    const log: string[] = [];
    const known: RefFacts = { repoId: 7, tagNames: ["main/src"] };
    expect(await resolveRoute(route("main/src/x.ts"), logged(api(MAIN_A), log), known)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    expect(log).toEqual(["pin:7", "heads:main"]);
    // a known tag that merely shares a string prefix is not the ref
    const other: RefFacts = { repoId: 7, tagNames: ["mainline"] };
    expect((await resolveRoute(route("main/src/x.ts"), api(MAIN_A), other)).ok).toBe(true);
  });

  it("reports no facts when the id read fails, the tag list is truncated or the tag read fails", async () => {
    const learned: RefFacts[] = [];
    const sink = (f: RefFacts) => learned.push(f);
    const r = route("main/a.ts");
    await resolveRoute(r, api({ ...MAIN_A, repoId: { ok: false, reason: "error" } }), undefined, sink);
    const cut: ApiResult<{ heads: Head[]; complete: boolean }> = { ok: true, value: { heads: [], complete: false } };
    await resolveRoute(r, api({ ...MAIN_A, tagsResult: cut }), undefined, sink);
    await resolveRoute(r, api({ ...MAIN_A, tagsResult: { ok: false, reason: "rate-limited" } }), undefined, sink);
    expect(learned).toEqual([]);
  });

  it("a SHA route with known facts still checks that the SHA is a commit", async () => {
    const log: string[] = [];
    const f: Fake = { commits: { [SHA_A]: true } };
    const known: RefFacts = { repoId: 7, tagNames: [] };
    const out = await resolveRoute(route(`${SHA_A}/a.ts`), logged(api(f), log), known);
    expect(out).toEqual({ ok: true, repoId: 7, resolution: { kind: "commit", sha: SHA_A } });
    expect(log).toEqual(["pin:7", `heads:${SHA_A}`, "isCommit"]);
  });

  it("maps a rejecting pin to unavailable without throwing", async () => {
    const boom: GithubApi = {
      ...api(MAIN_A),
      pin: () => {
        throw new TypeError("adapter bug");
      },
    };
    expect(await resolveRoute(route("main/a.ts"), boom, { repoId: 7, tagNames: [] })).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});
