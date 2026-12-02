import { describe, expect, it } from "vitest";
import { type ApiResult, type GithubApi, type Head, pickLongestBranch, resolveRoute } from "./refResolver";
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
