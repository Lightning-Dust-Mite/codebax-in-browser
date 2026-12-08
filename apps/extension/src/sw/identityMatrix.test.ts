// CIB-25 wrong-commit matrix at the service-worker boundary (threat model T3). Every case seeds a store that HOLDS a tempting
// shard (one a careless resolver or handler would serve) and asserts the reply is the refusal, never `indexed`. Each refusal
// group has a positive control: the same store answers `indexed` when only the guarded condition is benign, so the store is
// known to be reachable. Where two guards overlap, the case says so and each guard is pinned alone ("guards pinned at their own layer"). No network: the repository API is a fake.
//
// Option A (CIB-25): every request carries the commit SHA the page displays (`observed`). Unless a test passes one explicitly, the
// helpers send what a faithful page would show (the tip of the branch the URL names, or the SHA in the URL), so the refusal cases
// stay about their own guard. The "route memo" group holds the tests that used to CHARACTERISE stale-commit windows (#169); they
// now assert the fail-closed behaviour: a moved branch is `stale` for the old hint at once, and no tip is remembered.

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { PY_ANALYZER, TS_ANALYZER } from "../analyzer/analysisKey";
import { type DefShard, encodeShard } from "../defShard";
import { decodeShardData, parseShardReply } from "../messages";
import { type ApiFailure, type ApiResult, type GithubApi, type Head, pickLongestBranch } from "../refResolver";
import { type BlobRoute, parseGithubUrl } from "../route";
import { identifyCommit, SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { openShardStore } from "../store/shardStore";
import { createCallBudget } from "./callBudget";
import { createRefMemo } from "./refMemo";
import { createRouteBound, DEFAULT_WINDOW_MS } from "./routeBound";
import { handleShardQuery, type ShardQueryDeps } from "./shardQuery";
import { createTipCoalescer } from "./tipReads";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
const ID = "ext-id";
/** Budgets far above anything these tests spend, so no test here is ever refused by one. */
const GENEROUS = { maxCallsPerTab: 100_000, maxCallsPerWindow: 100_000, maxCallsPerHour: 100_000 };
const FILE = "src/x.ts";
const REPO_ID = 42;

const sender = (url: string) => ({ id: ID, url, frameId: 0, tab: {} });
const blob = (ref: string, path = FILE) => `https://github.com/o/r/blob/${ref}/${path}`;

function keyOf(over: Partial<SnapshotKey> = {}): SnapshotKey {
  return {
    host: "github.com",
    repoId: REPO_ID,
    sha: SHA_A,
    configFingerprint: "fp-1",
    analyzer: { ...TS_ANALYZER },
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    ...over,
  };
}

/** A valid shard for `path`; `n` makes shards for different commits differ byte for byte. */
function shardFor(path: string, n: number): Uint8Array {
  const occ = new Uint32Array(3 * n);
  const targets = new Uint32Array(3 * n);
  for (let i = 0; i < n; i++) {
    occ.set([i + 1, 0, 1], 3 * i);
    targets.set([0, 1, 0], 3 * i);
  }
  const shard: DefShard = { paths: [path], occ, targets, flags: new Uint8Array(n) };
  return encodeShard(shard);
}

const FAIL = {
  limited: { ok: false, reason: "rate-limited" } as ApiFailure,
  missing: { ok: false, reason: "not-found" } as ApiFailure,
  error: { ok: false, reason: "error" } as ApiFailure,
};

type Page = { heads: Head[]; complete: boolean };
type Fake = {
  heads?: Head[];
  tags?: Head[];
  headsResult?: ApiResult<Page>;
  tagsResult?: ApiResult<Page>;
  repoId?: ApiResult<number>;
  commit?: ApiResult<boolean>;
};

function fakeApi(f: Fake): GithubApi {
  const page = (all: Head[] | undefined, prefix: string): ApiResult<Page> => ({
    ok: true,
    value: { heads: (all ?? []).filter((h) => h.name.startsWith(prefix)), complete: true },
  });
  return {
    repoId: async () => f.repoId ?? { ok: true, value: REPO_ID },
    isCommit: async () => f.commit ?? { ok: true, value: false },
    matchingHeads: async (_o, _r, prefix) => f.headsResult ?? page(f.heads, prefix),
    matchingTags: async (_o, _r, prefix) => f.tagsResult ?? page(f.tags, prefix),
    pin: () => undefined,
  };
}

let factory: IDBFactory;

async function seed(key: SnapshotKey, shards: Record<string, Uint8Array>): Promise<void> {
  const s = await openShardStore({ factory });
  expect((await s.putSnapshot(key, new Map(Object.entries(shards)))).ok).toBe(true);
  s.close();
}

function deps(f: Fake, over: Partial<ShardQueryDeps> = {}): ShardQueryDeps {
  const api = fakeApi(f);
  return {
    createApi: () => api,
    openStore: () => openShardStore({ factory }),
    runtimeId: ID,
    bound: createRouteBound(),
    refMemo: createRefMemo(),
    tips: createTipCoalescer(),
    budget: createCallBudget(GENEROUS), // the budgets have their own tests; these tests count calls, not refusals
    ...over,
  };
}

const SHA40 = /^[0-9a-f]{40}$/;

/** What a faithful page shows: the URL's SHA, or the tip of the longest branch the URL names (A when there is none or it is malformed). */
function hintFor(f: Fake, href: string): string {
  const r = parseGithubUrl(href);
  if (r === null) return SHA_A;
  if (r.sha !== undefined) return r.sha;
  const heads = f.heads ?? (f.headsResult?.ok === true ? f.headsResult.value.heads : []);
  const sha = pickLongestBranch(r.refAndPath, heads)?.sha ?? SHA_A;
  return SHA40.test(sha) ? sha : SHA_A;
}

const ask = (f: Fake, href: string, over: Partial<ShardQueryDeps> = {}, observed?: string) =>
  handleShardQuery(deps(f, over), { kind: "shard", href, observed: observed ?? hintFor(f, href) }, sender(href));

/** The shard bytes of an `indexed` reply, or a thrown description of what came back instead. */
async function indexedBytes(
  f: Fake,
  href: string,
  over: Partial<ShardQueryDeps> = {},
  observed?: string,
): Promise<number[]> {
  const reply = await ask(f, href, over, observed);
  const parsed = parseShardReply(reply);
  if (parsed === null || !parsed.ok || parsed.status !== "indexed") throw new Error(JSON.stringify(reply));
  return Array.from(decodeShardData(parsed) ?? []);
}

const bytes = (n: number, path = FILE) => Array.from(shardFor(path, n));
const NO_ANSWER = { ok: false, reason: "unavailable" };
const UNINDEXED = { ok: true, status: "unindexed" };

const MAIN: Head[] = [{ name: "main", sha: SHA_A }];

beforeEach(async () => {
  factory = new IDBFactory();
  // Two commits of one repository, distinguishable by their shard bytes: A is `main`'s tip, B is some other commit.
  await seed(keyOf({ sha: SHA_A }), { [FILE]: shardFor(FILE, 1) });
  await seed(keyOf({ sha: SHA_B }), { [FILE]: shardFor(FILE, 2) });
});

describe("tag versus branch ambiguity never answers", () => {
  it("control: a branch URL with no tag in play answers from the branch tip", async () => {
    expect(await indexedBytes({ heads: MAIN }, blob("main"))).toEqual(bytes(1));
  });

  it.each([
    ["a tag named like the branch", [{ name: "main", sha: SHA_B }]],
    ["a tag named like a path prefix of the URL (`main/src`)", [{ name: "main/src", sha: SHA_B }]],
    // refResolver.ts:52 `refAndPath === name`: the startsWith(`${name}/`) arm cannot see a tag that is the WHOLE path.
    ["a tag named exactly like the whole ref-and-path (`main/src/x.ts`)", [{ name: `main/${FILE}`, sha: SHA_B }]],
  ])("refuses %s even though the branch tip is indexed", async (_name, tags) => {
    expect(await ask({ heads: MAIN, tags }, blob("main"))).toEqual(NO_ANSWER);
  });

  it("does not over-refuse: a tag that merely shares a string prefix is not the ref", async () => {
    const f: Fake = { heads: MAIN, tags: [{ name: "mainline", sha: SHA_B }] };
    expect(await indexedBytes(f, blob("main"))).toEqual(bytes(1));
  });
});

describe("truncated, failed and rate-limited resolution never answers", () => {
  it.each<[string, Fake]>([
    ["branch list may be truncated", { headsResult: { ok: true, value: { heads: MAIN, complete: false } } }],
    ["tag list may be truncated", { heads: MAIN, tagsResult: { ok: true, value: { heads: [], complete: false } } }],
  ])("refuses when the %s", async (_name, f) => {
    expect(await ask(f, blob("main"))).toEqual(NO_ANSWER);
  });

  const failing: [string, (r: ApiFailure) => Fake][] = [
    ["repository id", (r) => ({ heads: MAIN, repoId: r })],
    ["branch lookup", (r) => ({ heads: MAIN, headsResult: r })],
    ["tag lookup", (r) => ({ heads: MAIN, tagsResult: r })],
  ];
  it.each(failing)("answers nothing but a typed refusal when the %s fails", async (_stage, make) => {
    expect(await ask(make(FAIL.limited), blob("main"))).toEqual({ ok: false, reason: "rate-limited" });
    for (const r of [FAIL.missing, FAIL.error]) expect(await ask(make(r), blob("main"))).toEqual(NO_ANSWER);
  });

  it("answers nothing but a typed refusal when the commit check of a SHA URL fails", async () => {
    const href = blob(SHA_B);
    expect(await ask({ commit: FAIL.limited }, href)).toEqual({ ok: false, reason: "rate-limited" });
    for (const r of [FAIL.missing, FAIL.error]) expect(await ask({ commit: r }, href)).toEqual(NO_ANSWER);
  });
});

describe("SHA URLs: the claim must be a commit and not a branch", () => {
  const href = blob(SHA_B);

  it("control: a SHA the repository confirms as a commit answers from that commit's shard", async () => {
    expect(await indexedBytes({ commit: { ok: true, value: true } }, href)).toEqual(bytes(2));
  });

  it("refuses a SHA the repository does not know, though a shard is stored under it", async () => {
    expect(await ask({ commit: { ok: true, value: false } }, href)).toEqual(NO_ANSWER);
  });

  // The branch's tip IS the claimed SHA, so the only thing that can refuse it is the SHA-route guard at snapshot.ts:46
  // (`kind === "branch"` => ambiguous-ref): without it identifyCommit would see resolution.sha === route.sha and answer commit B.
  it.each([
    ["a branch named exactly like the SHA", { name: SHA_B, sha: SHA_B }],
    ["a branch named `<sha>/src` that would read the URL as a branch path", { name: `${SHA_B}/src`, sha: SHA_B }],
  ])("refuses %s, answering for neither the commit nor the branch tip", async (_name, head) => {
    expect(await ask({ heads: [head], commit: { ok: true, value: true } }, href)).toEqual(NO_ANSWER);
  });

  // Tag named like the SHA: refResolver.ts:84 (couldBeRef, :52) refuses before the commit check; without it the commit control above answers.
  it.each([
    ["a tag named exactly like the SHA", [{ name: SHA_B, sha: SHA_A }]],
    ["a tag named `<sha>/src/x.ts`, the whole ref-and-path", [{ name: `${SHA_B}/${FILE}`, sha: SHA_A }]],
  ])("refuses %s even though the repository confirms the SHA as a commit", async (_name, tags) => {
    expect(await ask({ tags, commit: { ok: true, value: true } }, href)).toEqual(NO_ANSWER);
  });

  // End to end only: BOTH route.ts (a short or upper-case first segment is not a SHA claim, so it is a branch route) and
  // snapshot.ts:43 (a non-40-lowercase-hex resolution sha is `unverified`) refuse this, so removing ONE of them does not flip it.
  // Each guard is pinned alone in "guards pinned at their own layer" below.
  it("end to end, a short or upper-case SHA is never read as the commit it abbreviates (double-guarded)", async () => {
    for (const ref of [SHA_B.slice(0, 7), SHA_B.toUpperCase()]) {
      expect(await ask({ commit: { ok: true, value: true } }, blob(ref))).toEqual(NO_ANSWER);
    }
  });
});

describe("guards pinned at their own layer", () => {
  const routeOf = (ref: string): BlobRoute => {
    const r = parseGithubUrl(blob(ref));
    if (r === null) throw new Error("unparsable");
    return r;
  };

  // Kills route.ts's `SHA = /^[0-9a-f]{40}$/` (route.ts:23, used at :63): loosened to short or upper-case, `sha` would be set and a SHA claim made.
  it("route.ts claims a commit only for a 40-char lower-case hex first segment", () => {
    expect(routeOf(SHA_B).sha).toBe(SHA_B);
    for (const ref of [SHA_B.slice(0, 7), SHA_B.toUpperCase(), `${SHA_B}0`, SHA_B.slice(1)])
      expect(routeOf(ref).sha).toBeUndefined();
  });

  // Kills snapshot.ts:43 alone: route.ts parses `main` as a branch route, so only the resolution's sha check can refuse.
  it("snapshot.ts refuses a resolution whose sha is short, upper-case or empty", () => {
    for (const sha of [SHA_B.slice(0, 7), SHA_B.toUpperCase(), ""])
      expect(identifyCommit(routeOf("main"), { kind: "branch", name: "main", sha })).toEqual({
        ok: false,
        reason: "unverified",
      });
  });

  // The same snapshot.ts:43 guard through the worker: the store holds a lower-case commit-A shard, but the API tip is mangled.
  it("the worker refuses a branch whose API tip is short or upper-case, instead of looking it up", async () => {
    for (const sha of [SHA_A.slice(0, 7), SHA_A.toUpperCase()])
      expect(await ask({ heads: [{ name: "main", sha }] }, blob("main"))).toEqual(NO_ANSWER);
  });

  // Kills refResolver.ts pickLongestBranch (`startsWith(name/)` and the non-empty remainder): called alone, an adapter that
  // ignores the prefix query (or a sibling like `gone2`) must still not bind.
  it("pickLongestBranch binds only a whole path-segment prefix with a remainder", () => {
    const heads: Head[] = [{ name: "gone2", sha: SHA_B }];
    expect(pickLongestBranch("gone/src/x.ts", heads)).toBeNull();
    expect(pickLongestBranch("gone2", heads)).toBeNull(); // the name is the whole ref-and-path: no file remains
    expect(pickLongestBranch("gone2/x.ts", heads)).toEqual(heads[0]);
  });

  // Kills snapshot.ts:52-53 (name must be a strict path-segment prefix) when the resolver is bypassed.
  it("identifyCommit refuses a branch name that is not a strict path-segment prefix", () => {
    for (const name of ["mai", "main/src/x.ts", "main2", "other"])
      expect(identifyCommit(routeOf("main"), { kind: "branch", name, sha: SHA_A })).toEqual({
        ok: false,
        reason: "ref-mismatch",
      });
  });
});

describe("branch binding picks the right commit", () => {
  const heads: Head[] = [
    { name: "feature", sha: SHA_A },
    { name: "feature/x", sha: SHA_B },
  ];

  it("binds the LONGEST branch: `feature/x` serves commit B, not `feature` at commit A", async () => {
    const href = blob("feature/x");
    expect(await indexedBytes({ heads }, href)).toEqual(bytes(2));
    expect(await indexedBytes({ heads: [...heads].reverse() }, href)).toEqual(bytes(2));
  });

  it("falls back to the shorter branch only when the longer one does not exist, and reads the rest as the path", async () => {
    await seed(keyOf({ sha: SHA_C }), { "x/src/x.ts": shardFor("x/src/x.ts", 3) });
    const only: Head[] = [{ name: "feature", sha: SHA_C }];
    expect(await indexedBytes({ heads: only }, blob("feature/x", FILE))).toEqual(bytes(3, "x/src/x.ts"));
    expect(await ask({ heads: only }, blob("feature/y", FILE))).toEqual(UNINDEXED);
  });

  // Both stores below are tempting (main is indexed). The first row only shows the prefix query returned nothing; the second has
  // the adapter hand back an unrelated branch regardless of the prefix, so only the resolver's own matching (pickLongestBranch,
  // see "guards pinned at their own layer") stands between it and a wrong-commit answer.
  it("serves nothing for a branch that does not exist, though other branches are indexed", async () => {
    expect(await ask({ heads: MAIN }, blob("gone"))).toEqual(NO_ANSWER);
    const ignoresPrefix: ApiResult<{ heads: Head[]; complete: boolean }> = {
      ok: true,
      value: { heads: [...MAIN, { name: "gone2", sha: SHA_B }], complete: true },
    };
    expect(await ask({ headsResult: ignoresPrefix }, blob("gone"))).toEqual(NO_ANSWER);
  });
});

describe("look-alike ref spellings fail closed", () => {
  // The adapter is made to ignore the prefix query and return `main`/`café` whatever was asked, so the refusal comes from the
  // resolver's own exact, case- and normalization-sensitive match (refResolver.ts pickLongestBranch), not from the fake's filter.
  const everything = (heads: Head[]): Fake => ({ headsResult: { ok: true, value: { heads, complete: true } } });
  const NFC = "caf\u00e9";
  const NFD = "cafe\u0301";

  it("control: the exact spelling binds the branch", async () => {
    expect(await indexedBytes(everything(MAIN), blob("main"))).toEqual(bytes(1));
    expect(await indexedBytes(everything([{ name: NFC, sha: SHA_A }]), blob(NFC))).toEqual(bytes(1));
  });

  it("refuses a `refs/heads/`-prefixed URL: the adapter returns bare names, and the URL ref is never rewritten", async () => {
    expect(await ask(everything(MAIN), blob("refs/heads/main"))).toEqual(NO_ANSWER);
  });

  it("refuses a branch spelled with a trailing dot", async () => {
    expect(await ask(everything(MAIN), blob("main."))).toEqual(NO_ANSWER);
    expect(await ask(everything(MAIN), blob("main.", "a/b.ts"))).toEqual(NO_ANSWER);
  });

  it("refuses a Unicode-normalization variant of an existing branch name (NFD URL, NFC branch, and the reverse)", async () => {
    expect(NFC).not.toBe(NFD);
    expect(await ask(everything([{ name: NFC, sha: SHA_A }]), blob(NFD))).toEqual(NO_ANSWER);
    expect(await ask(everything([{ name: NFD, sha: SHA_A }]), blob(NFC))).toEqual(NO_ANSWER);
  });
});

describe("a moved branch is refused for the old hint at once, and no tip is remembered", () => {
  // ONE createRouteBound, ONE createRefMemo and ONE fake clock across every request, like the real worker lifetime. The fake API is
  // mutable and counts every adapter call, so a re-read and a memo hit are told apart by calls, not by guesswork.
  function rig(slowTagsMs = 0) {
    let t = 1_000_000;
    const state: Fake = { heads: [{ name: "main", sha: SHA_A }] };
    let calls = 0;
    const bound = createRouteBound({ now: () => t });
    const refMemo = createRefMemo({ now: () => t });
    const over: Partial<ShardQueryDeps> = {
      bound,
      refMemo,
      tips: createTipCoalescer(),
      budget: createCallBudget({ ...GENEROUS, now: () => t }),
      createApi: () => {
        const inner = fakeApi(state);
        return {
          repoId: async (...a: Parameters<GithubApi["repoId"]>) => {
            calls++;
            return inner.repoId(...a);
          },
          isCommit: async (...a: Parameters<GithubApi["isCommit"]>) => {
            calls++;
            return inner.isCommit(...a);
          },
          matchingHeads: async (...a: Parameters<GithubApi["matchingHeads"]>) => {
            calls++;
            return inner.matchingHeads(...a); // the tip is read HERE, at the start of the resolution
          },
          matchingTags: async (...a: Parameters<GithubApi["matchingTags"]>) => {
            calls++;
            const res = await inner.matchingTags(...a);
            t += slowTagsMs; // the clock then moves while "the network is slow"
            return res;
          },
          pin: inner.pin,
        };
      },
    };
    return {
      state,
      advance: (ms: number) => {
        t += ms;
      },
      calls: () => calls,
      ask: (href: string, observed: string) => ask(state, href, over, observed),
      bytes: (href: string, observed: string) => indexedBytes(state, href, over, observed),
    };
  }

  // Flipped from the #169 KNOWN-RISK characterisation (a push inside the 10 s branch memo was answered with the PREVIOUS tip). The
  // memo is gone: the old hint is refused (`stale`), the new hint is answered from a fresh read, and neither costs more than one call.
  it("a push inside the former 10 s window: the old hint is stale, the new tip is answered at once", async () => {
    await seed(keyOf({ sha: SHA_C }), { [FILE]: shardFor(FILE, 8) });
    const r = rig();
    expect(await r.bytes(blob("main"), SHA_A)).toEqual(bytes(1)); // main = A
    expect(r.calls()).toBe(3);
    r.state.heads = [{ name: "main", sha: SHA_C }]; // a push moves main to C (indexed)
    r.advance(9_999);
    expect(await r.ask(blob("main"), SHA_A)).toEqual({ ok: false, reason: "stale" }); // was: A answered
    expect(r.calls()).toBe(4);
    expect(await r.bytes(blob("main"), SHA_C)).toEqual(bytes(8)); // C, not A
    expect(r.calls()).toBe(5);
  });

  // Flipped from the KNOWN-RISK wrong-branch window: the longer branch `feature/x` created inside the memo used to keep binding the
  // shorter `feature`. The branch list is read fresh, so the longest split is re-derived on every request.
  it("a longer branch created inside the former window is bound at once; the hint of the shorter branch is stale", async () => {
    await seed(keyOf({ sha: SHA_C }), { "x/src/x.ts": shardFor("x/src/x.ts", 3) });
    const r = rig();
    r.state.heads = [{ name: "feature", sha: SHA_C }];
    const href = blob("feature/x");
    expect(await r.bytes(href, SHA_C)).toEqual(bytes(3, "x/src/x.ts")); // `feature` at C, path `x/src/x.ts`
    r.state.heads = [
      { name: "feature", sha: SHA_C },
      { name: "feature/x", sha: SHA_B },
    ];
    r.advance(9_999);
    expect(await r.ask(href, SHA_C)).toEqual({ ok: false, reason: "stale" }); // was: answered as `x/src/x.ts` of `feature`
    expect(await r.bytes(href, SHA_B)).toEqual(bytes(2)); // `feature/x` at B, path `src/x.ts`, no waiting for a window
    expect(r.calls()).toBe(5);
  });

  // Flipped from the KNOWN-RISK `at = done` window (memo age started when the resolution FINISHED). Nothing about the tip is
  // remembered now, so a slow resolution cannot lengthen any staleness window.
  it("a slow resolution does not extend a window: the tip read is never reused", async () => {
    await seed(keyOf({ sha: SHA_C }), { [FILE]: shardFor(FILE, 8) });
    const r = rig(9_000); // the tag lookup takes 9 s after the tip was read
    expect(await r.bytes(blob("main"), SHA_A)).toEqual(bytes(1));
    r.state.heads = [{ name: "main", sha: SHA_C }]; // pushed right after the tip read
    r.advance(9_999);
    expect(await r.ask(blob("main"), SHA_A)).toEqual({ ok: false, reason: "stale" });
    expect(await r.bytes(blob("main"), SHA_C)).toEqual(bytes(8));
    expect(r.calls()).toBe(5);
  });

  it("pins the numeric windows: a SHA success lives 60 s, a branch tip lives 0 s", async () => {
    expect(DEFAULT_WINDOW_MS).toBe(60_000);
    await seed(keyOf({ sha: SHA_C }), { [FILE]: shardFor(FILE, 8) });
    const r = rig();
    r.state.commit = { ok: true, value: true };
    expect(await r.bytes(blob("main"), SHA_A)).toEqual(bytes(1));
    expect(await r.bytes(blob(SHA_B), SHA_B)).toEqual(bytes(2));
    expect(r.calls()).toBe(7); // 3 for the branch, 4 for the SHA route
    r.state.heads = [{ name: "main", sha: SHA_C }];
    r.advance(9_999);
    expect(await r.ask(blob("main"), SHA_A)).toEqual({ ok: false, reason: "stale" }); // no branch memo
    expect(await r.bytes(blob("main"), SHA_C)).toEqual(bytes(8));
    expect(r.calls()).toBe(9);
    r.state.commit = { ok: true, value: false };
    r.advance(50_000); // 59 999 ms since the SHA was memoized
    expect(await r.bytes(blob(SHA_B), SHA_B)).toEqual(bytes(2));
    expect(r.calls()).toBe(9); // memoized, no calls
    r.advance(1);
    expect(await r.ask(blob(SHA_B), SHA_B)).toEqual(NO_ANSWER); // SHA memo gone at 60 000 ms
    expect(r.calls()).toBe(13);
  });

  it("a moved branch is never answered from the old hint, then rebinds to each new tip with one call", async () => {
    await seed(keyOf({ sha: SHA_C }), { [FILE]: shardFor(FILE, 8) });
    const r = rig();
    expect(await r.bytes(blob("main"), SHA_A)).toEqual(bytes(1));
    r.state.heads = [{ name: "main", sha: SHA_C }];
    r.advance(1);
    expect(await r.bytes(blob("main"), SHA_C)).toEqual(bytes(8)); // C, never A
    r.state.heads = [{ name: "main", sha: SHA_B }]; // moves again
    r.advance(1);
    expect(await r.ask(blob("main"), SHA_C)).toEqual({ ok: false, reason: "stale" });
    expect(await r.bytes(blob("main"), SHA_B)).toEqual(bytes(2));
    expect(r.calls()).toBe(3 + 1 + 1 + 1);
  });

  it("a moved branch whose new commit is not indexed answers `unindexed` for its own hint and `stale` for the old one", async () => {
    const r = rig();
    expect(await r.bytes(blob("main"), SHA_A)).toEqual(bytes(1));
    r.state.heads = [{ name: "main", sha: "d".repeat(40) }];
    r.advance(1);
    expect(await r.ask(blob("main"), SHA_A)).toEqual({ ok: false, reason: "stale" });
    expect(await r.ask(blob("main"), "d".repeat(40))).toEqual(UNINDEXED);
    expect(r.calls()).toBe(5);
  });

  it("the store is read per request: a shard indexed after an `unindexed` answer is served next time, for 1 call", async () => {
    const r = rig();
    r.state.heads = [{ name: "main", sha: SHA_C }];
    expect(await r.ask(blob("main"), SHA_C)).toEqual(UNINDEXED);
    await seed(keyOf({ sha: SHA_C }), { [FILE]: shardFor(FILE, 8) });
    r.advance(1000);
    expect(await r.bytes(blob("main"), SHA_C)).toEqual(bytes(8));
    expect(r.calls()).toBe(4);
  });

  it("keeps a confirmed commit SHA for the 60 s window, no longer, and a branch read never lends its commit to a SHA URL", async () => {
    const r = rig();
    r.state.commit = { ok: true, value: true };
    expect(await r.bytes(blob(SHA_B), SHA_B)).toEqual(bytes(2));
    r.state.commit = { ok: true, value: false }; // the repository now disowns it (e.g. garbage collected)
    r.advance(DEFAULT_WINDOW_MS - 1);
    expect(await r.bytes(blob(SHA_B), SHA_B)).toEqual(bytes(2)); // memoized: the SHA is immutable, one window is accepted
    expect(r.calls()).toBe(4);
    r.advance(1);
    expect(await r.ask(blob(SHA_B), SHA_B)).toEqual(NO_ANSWER); // re-resolved at the window end: now refused
    expect(r.calls()).toBe(8);
    // a read of `main` (tip A) is not lent to a FRESH SHA URL (C), which answers from its own commit
    await seed(keyOf({ sha: SHA_C }), { [FILE]: shardFor(FILE, 9) });
    expect(await r.bytes(blob("main"), SHA_A)).toEqual(bytes(1));
    expect(r.calls()).toBe(11);
    r.state.commit = { ok: true, value: true };
    expect(await r.bytes(blob(SHA_C), SHA_C)).toEqual(bytes(9));
    expect(r.calls()).toBe(14); // 15 before CIB-143: the repository id read at the window end is reused by this fresh SHA URL
  });

  it("a SHA URL is never answered for a hint that is another commit, even one that is indexed, and costs no call", async () => {
    const r = rig();
    r.state.commit = { ok: true, value: true };
    expect(await r.ask(blob(SHA_B), SHA_A)).toEqual({ ok: false, reason: "stale" });
    expect(r.calls()).toBe(0);
  });
});

describe("identity fields isolate the store", () => {
  it("answers for a repository with the same name but another id only from its own shards", async () => {
    // The fork shares commit A and its name pattern, but the API says it is repository 99: no shard of 42 may answer.
    expect(await ask({ heads: MAIN, repoId: { ok: true, value: 99 } }, blob("main"))).toEqual(UNINDEXED);
    await seed(keyOf({ repoId: 99, sha: SHA_A }), { [FILE]: shardFor(FILE, 5) });
    expect(await indexedBytes({ heads: MAIN, repoId: { ok: true, value: 99 } }, blob("main"))).toEqual(bytes(5));
    expect(await indexedBytes({ heads: MAIN }, blob("main"))).toEqual(bytes(1));
  });

  it("keeps the two analyzers apart: the same path under the other language's key is not an answer", async () => {
    const py = "a.py";
    const pyHref = blob("main", py);
    const on = { pythonEnabled: true };
    await seed(keyOf({ configFingerprint: "fp-ts" }), { [py]: shardFor(py, 4) }); // stored under the TypeScript analyzer only
    expect(await ask({ heads: MAIN }, pyHref, on)).toEqual(UNINDEXED);
    await seed(keyOf({ analyzer: { ...PY_ANALYZER }, configFingerprint: "fp-py" }), { [py]: shardFor(py, 6) });
    expect(await indexedBytes({ heads: MAIN }, pyHref, on)).toEqual(bytes(6, py));
    // and a TypeScript file is never answered from a Python-keyed snapshot
    await seed(keyOf({ sha: SHA_C, analyzer: { ...PY_ANALYZER } }), { [FILE]: shardFor(FILE, 7) });
    expect(await ask({ heads: [{ name: "main", sha: SHA_C }] }, blob("main"))).toEqual(UNINDEXED);
  });

  it("does not answer an advanced branch from the commit it was indexed at, and rebinds once the new commit is indexed", async () => {
    const moved: Head[] = [{ name: "main", sha: SHA_C }];
    expect(await ask({ heads: moved }, blob("main"))).toEqual(UNINDEXED);
    await seed(keyOf({ sha: SHA_C }), { [FILE]: shardFor(FILE, 8) });
    expect(await indexedBytes({ heads: moved }, blob("main"))).toEqual(bytes(8));
    // a page that still shows the commit the branch was indexed at is refused, not answered with A's shard
    expect(await ask({ heads: moved }, blob("main"), {}, SHA_A)).toEqual({ ok: false, reason: "stale" });
  });
});

// ADR-0007 A3, A6, A7: the same matrix against PARTIAL entries (CIB-91). Every refusal and every `unindexed` expectation above is
// unchanged when the tempting snapshots are partial: a partial entry never answers for another repository, commit, ref spelling or analyzer.
// The positive controls become `incomplete`, which echoes the verified commit and path (a client compares both, exactly as for `indexed`).
describe("the identity matrix against partial entries", () => {
  async function seedPartial(key: SnapshotKey, shards: Record<string, Uint8Array>): Promise<void> {
    const s = await openShardStore({ factory });
    expect((await s.putSnapshot(key, new Map(Object.entries(shards)), { completeness: "partial" })).ok).toBe(true);
    s.close();
  }
  const incomplete = (sha: string, path = FILE) => ({ ok: true, status: "incomplete", sha, path });

  beforeEach(async () => {
    factory = new IDBFactory();
    await seedPartial(keyOf({ sha: SHA_A }), { [FILE]: shardFor(FILE, 1) });
    await seedPartial(keyOf({ sha: SHA_B }), { [FILE]: shardFor(FILE, 2) });
  });

  it("controls: a branch URL, a confirmed SHA, the longest branch and a prefix-sharing tag answer `incomplete` for their own commit", async () => {
    expect(await ask({ heads: MAIN }, blob("main"))).toEqual(incomplete(SHA_A));
    expect(await ask({ commit: { ok: true, value: true } }, blob(SHA_B))).toEqual(incomplete(SHA_B));
    const heads: Head[] = [
      { name: "feature", sha: SHA_A },
      { name: "feature/x", sha: SHA_B },
    ];
    expect(await ask({ heads }, blob("feature/x"))).toEqual(incomplete(SHA_B));
    expect(await ask({ heads: MAIN, tags: [{ name: "mainline", sha: SHA_B }] }, blob("main"))).toEqual(
      incomplete(SHA_A),
    );
  });

  it.each([
    ["a tag named like the branch", { heads: MAIN, tags: [{ name: "main", sha: SHA_B }] }, blob("main")],
    ["a tag named like a path prefix", { heads: MAIN, tags: [{ name: "main/src", sha: SHA_B }] }, blob("main")],
    [
      "a tag named like the whole ref-and-path",
      { heads: MAIN, tags: [{ name: `main/${FILE}`, sha: SHA_B }] },
      blob("main"),
    ],
    ["a truncated branch list", { headsResult: { ok: true, value: { heads: MAIN, complete: false } } }, blob("main")],
    [
      "a truncated tag list",
      { heads: MAIN, tagsResult: { ok: true, value: { heads: [], complete: false } } },
      blob("main"),
    ],
    ["a SHA the repository does not know", { commit: { ok: true, value: false } }, blob(SHA_B)],
    [
      "a branch named like the SHA",
      { heads: [{ name: SHA_B, sha: SHA_B }], commit: { ok: true, value: true } },
      blob(SHA_B),
    ],
    [
      "a tag named like the SHA",
      { tags: [{ name: SHA_B, sha: SHA_A }], commit: { ok: true, value: true } },
      blob(SHA_B),
    ],
    ["a short SHA", { commit: { ok: true, value: true } }, blob(SHA_B.slice(0, 7))],
    ["an upper-case SHA", { commit: { ok: true, value: true } }, blob(SHA_B.toUpperCase())],
    ["a branch that does not exist", { heads: MAIN }, blob("gone")],
    ["a refs/heads/ spelling", { heads: MAIN }, blob("refs/heads/main")],
  ] as [string, Fake, string][])("refuses %s, answering nothing", async (_n, f, href) => {
    expect(await ask(f, href)).toEqual(NO_ANSWER);
  });

  it("a failing repository id, branch lookup, tag lookup or commit check is a typed refusal, never `incomplete`", async () => {
    for (const make of [
      (r: ApiFailure): Fake => ({ heads: MAIN, repoId: r }),
      (r: ApiFailure): Fake => ({ heads: MAIN, headsResult: r }),
      (r: ApiFailure): Fake => ({ heads: MAIN, tagsResult: r }),
    ]) {
      expect(await ask(make(FAIL.limited), blob("main"))).toEqual({ ok: false, reason: "rate-limited" });
      for (const r of [FAIL.missing, FAIL.error]) expect(await ask(make(r), blob("main"))).toEqual(NO_ANSWER);
    }
    expect(await ask({ commit: FAIL.limited }, blob(SHA_B))).toEqual({ ok: false, reason: "rate-limited" });
  });

  it("another repository id, another analyzer and another commit are `unindexed`; a stale hint is `stale`", async () => {
    expect(await ask({ heads: MAIN, repoId: { ok: true, value: 99 } }, blob("main"))).toEqual(UNINDEXED);
    const py = "a.py";
    await seedPartial(keyOf({ configFingerprint: "fp-ts" }), { [py]: shardFor(py, 4) }); // under the TypeScript analyzer only
    expect(await ask({ heads: MAIN }, blob("main", py), { pythonEnabled: true })).toEqual(UNINDEXED);
    await seedPartial(keyOf({ sha: SHA_C, analyzer: { ...PY_ANALYZER } }), { [FILE]: shardFor(FILE, 7) });
    expect(await ask({ heads: [{ name: "main", sha: SHA_C }] }, blob("main"))).toEqual(UNINDEXED);
    expect(await ask({ heads: MAIN }, blob("main"), {}, SHA_B)).toEqual({ ok: false, reason: "stale" });
  });

  it("a moved branch: the old hint is stale, the new tip is `unindexed` until that commit is stored, then `incomplete` for it", async () => {
    const moved: Head[] = [{ name: "main", sha: SHA_C }];
    expect(await ask({ heads: moved }, blob("main"))).toEqual(UNINDEXED);
    expect(await ask({ heads: moved }, blob("main"), {}, SHA_A)).toEqual({ ok: false, reason: "stale" });
    await seedPartial(keyOf({ sha: SHA_C }), { [FILE]: shardFor(FILE, 8) });
    expect(await ask({ heads: moved }, blob("main"))).toEqual(incomplete(SHA_C));
  });

  it("a tempting complete entry of ANOTHER commit never lends itself to a partial one", async () => {
    await seed(keyOf({ sha: SHA_C }), { [FILE]: shardFor(FILE, 9) });
    expect(await ask({ heads: MAIN }, blob("main"))).toEqual(incomplete(SHA_A)); // A stays partial: C's complete shard is not A's
  });
});
