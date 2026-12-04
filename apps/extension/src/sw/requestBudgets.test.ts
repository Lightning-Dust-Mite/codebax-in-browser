// CIB-25 PR 4b: call-unit budgets and the header-driven cool-down, end to end through `handleShardQuery`, the real GitHub adapter and
// the real budget, with a fake clock and a fake `fetch` standing in for api.github.com. Every test asserts how many fetches were made.
// Nothing here reads the real clock or waits for a timer.

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { createGithubApi } from "../githubApi";
import { openShardStore } from "../store/shardStore";
import { type CallBudgetOptions, createCallBudget } from "./callBudget";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { handleShardQuery } from "./shardQuery";
import { createTipCoalescer } from "./tipReads";

const SHA_A = "a".repeat(40);
const ID = "ext-id";
const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
const T0 = 1_700_000_000_000; // a real-looking epoch, so x-ratelimit-reset (seconds) can be written exactly
const LIMITED = { ok: false, reason: "rate-limited" } as const;
const TOO_MANY = { ok: false, reason: "too-many-requests" } as const;
const UNINDEXED = { ok: true, status: "unindexed" } as const;

let factory: IDBFactory;
beforeEach(() => {
  factory = new IDBFactory();
});

type Override = { status: number; headers: Record<string, string> };

/** A stand-in for api.github.com: serves repository 42 whose `main` is at A, counts fetches, and can be told to answer differently. */
function fakeGithub() {
  let fetches = 0;
  let override: Override | undefined;
  let extra: Record<string, string> = {};
  const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
    fetches++;
    const url = String(input);
    const path = url.replace("https://api.github.com", "").replace(/\?.*/, "");
    let body: unknown = {};
    if (path === "/repos/o/r") body = { id: 42 };
    else if (path.startsWith("/repositories/42/git/matching-refs/heads/"))
      body = [{ ref: "refs/heads/main", object: { sha: SHA_A, type: "commit" } }];
    else if (path.startsWith("/repositories/42/git/matching-refs/tags/")) body = [];
    const res = new Response(JSON.stringify(body), {
      status: override?.status ?? 200,
      headers: { ...extra, ...(override?.headers ?? {}) },
    });
    Object.defineProperty(res, "url", { value: url });
    return res;
  }) as typeof fetch;
  return {
    fetchFn,
    fetches: () => fetches,
    answer: (o: Override | undefined): void => {
      override = o;
    },
    headers: (h: Record<string, string>): void => {
      extra = h;
    },
  };
}

function rig(budget: CallBudgetOptions = {}) {
  let t = T0;
  const github = fakeGithub();
  const budgets = createCallBudget({ now: () => t, ...budget });
  const deps = {
    createApi: () => createGithubApi({ fetchFn: github.fetchFn, onRateSignal: budgets.observe }),
    openStore: () => openShardStore({ factory }),
    runtimeId: ID,
    bound: createRouteBound({ now: () => t }),
    refMemo: createRefMemo({ now: () => t }),
    tips: createTipCoalescer(),
    budget: budgets,
  };
  return {
    github,
    now: () => t,
    advance: (ms: number): void => {
      t += ms;
    },
    ask: (tab: number, href = PAGE) =>
      handleShardQuery(
        deps,
        { kind: "shard", href, observed: SHA_A },
        { id: ID, url: href, frameId: 0, tab: { id: tab } },
      ),
  };
}

describe("a rate-limit answer starts a cool-down read from the response headers", () => {
  it("a 429 with retry-after: refused with 0 calls from any tab until the retry-after, not the 5 minute fallback", async () => {
    const r = rig();
    r.github.answer({ status: 429, headers: { "retry-after": "10" } });
    expect(await r.ask(1)).toEqual(LIMITED);
    expect(r.github.fetches()).toBe(1);
    r.github.answer(undefined); // GitHub would answer again, but the worker must not ask
    expect(await r.ask(2)).toEqual(LIMITED);
    r.advance(9_999);
    expect(await r.ask(1)).toEqual(LIMITED);
    expect(r.github.fetches()).toBe(1);
    r.advance(1);
    expect(await r.ask(1)).toEqual(UNINDEXED); // exactly at the retry-after; an ignored header would still be refused here
    expect(r.github.fetches()).toBe(4); // cold: repository id, branch list, tag list
  });

  it("a 403 that names the limit with x-ratelimit-reset ends at the reset time", async () => {
    const r = rig();
    const reset = String((T0 + 45_000) / 1000);
    r.github.answer({ status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } });
    expect(await r.ask(1)).toEqual(LIMITED);
    r.github.answer(undefined);
    r.advance(44_999);
    expect(await r.ask(1)).toEqual(LIMITED);
    expect(r.github.fetches()).toBe(1);
    r.advance(1);
    expect(await r.ask(1)).toEqual(UNINDEXED);
  });

  it("x-ratelimit-remaining of 2 on a successful answer: that request is served, the next ones are refused with 0 calls until the reset", async () => {
    const r = rig();
    r.github.headers({ "x-ratelimit-remaining": "50", "x-ratelimit-reset": String((T0 + 3_600_000) / 1000) });
    expect(await r.ask(1)).toEqual(UNINDEXED); // cold, 3 calls
    r.github.headers({ "x-ratelimit-remaining": "2", "x-ratelimit-reset": String((T0 + 30_000) / 1000) });
    r.advance(1);
    expect(await r.ask(1)).toEqual(UNINDEXED); // warm: the one call succeeded with 2 left, so it is served
    expect(r.github.fetches()).toBe(4);
    expect(await r.ask(1)).toEqual(LIMITED);
    expect(await r.ask(2)).toEqual(LIMITED);
    expect(r.github.fetches()).toBe(4);
    r.advance(29_998); // the reset is T0 + 30 000
    expect(await r.ask(1)).toEqual(LIMITED);
    r.advance(1);
    expect(await r.ask(1)).toEqual(UNINDEXED);
    expect(r.github.fetches()).toBe(5);
  });

  it("a response with remaining 3 does not start one", async () => {
    const r = rig();
    r.github.headers({ "x-ratelimit-remaining": "3", "x-ratelimit-reset": String((T0 + 30_000) / 1000) });
    expect(await r.ask(1)).toEqual(UNINDEXED);
    expect(await r.ask(1)).toEqual(UNINDEXED);
    expect(r.github.fetches()).toBe(4);
  });
});

describe("call-unit budgets through the handler", () => {
  it("meters per tab and per worker in calls: a cold request is 3 units, a warm one 1, and a tab is its own bucket", async () => {
    const r = rig({ maxCallsPerTab: 3, maxCallsPerWindow: 5, maxCallsPerHour: 1_000 });
    expect(await r.ask(1)).toEqual(UNINDEXED); // tab 1: 3 calls, exactly its cap
    expect(await r.ask(1)).toEqual(TOO_MANY); // tab 1 is spent although the worker has 2 left
    expect(r.github.fetches()).toBe(3);
    expect(await r.ask(2)).toEqual(UNINDEXED); // tab 2 is unaffected: a warm request is 1 call
    expect(await r.ask(2)).toEqual(UNINDEXED);
    expect(r.github.fetches()).toBe(5);
    expect(await r.ask(3)).toEqual(TOO_MANY); // tab 3 spent nothing, but the worker is at its cap of 5
    expect(r.github.fetches()).toBe(5);
    r.advance(60_000); // every spend is one window old, and so are the remembered id and tags: tab 3 is cold again
    expect(await r.ask(3)).toEqual(UNINDEXED);
    expect(r.github.fetches()).toBe(8);
  });

  it("concurrent tabs cost calls, not requests: 5 warm tabs at once make 1 tip read and spend 1 unit, not 5", async () => {
    const r = rig({ maxCallsPerTab: 1_000, maxCallsPerWindow: 4, maxCallsPerHour: 1_000 });
    expect(await r.ask(1)).toEqual(UNINDEXED); // cold: 3 of the worker's 4 units; the id and tag facts are now remembered
    r.advance(1);
    const replies = await Promise.all([2, 3, 4, 5, 6].map((tab) => r.ask(tab)));
    expect(replies).toEqual([UNINDEXED, UNINDEXED, UNINDEXED, UNINDEXED, UNINDEXED]); // one creator paid the 4th unit; joiners paid nothing
    expect(r.github.fetches()).toBe(4);
    expect(await r.ask(7)).toEqual(TOO_MANY); // the worker is now at its cap
    expect(r.github.fetches()).toBe(4);
  });
});
