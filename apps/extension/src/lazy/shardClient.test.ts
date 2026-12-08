import { describe, expect, it, vi } from "vitest";
import { sampleShard } from "../../tests/shard-fixtures";
import { type DefShard, FLAG_ABSTAIN } from "../defShard";
import { createShardClient, type LookupRequest, type ShardSource } from "./lookup";
import type { ShardResult } from "./transport";

/** These tests are about route handling, not the hint: no hint on any page. */
const mk = (source: ShardSource) => createShardClient(source, () => null);

const A = "https://github.com/o/r/blob/main/a.py";
const B = "https://github.com/o/r/blob/main/b.py";
const req = (href: string, line: number, start: number): LookupRequest => ({ href, line, start, end: start + 1 });
const indexed = (shard: DefShard = sampleShard()): ShardResult => ({
  status: "indexed",
  shard,
  identity: { sha: "a".repeat(40), path: "a.py" },
});

function deferred() {
  let resolve!: (r: ShardResult) => void;
  const promise = new Promise<ShardResult>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("shard client", () => {
  it("asks the source exactly once per route and answers every click from memory", async () => {
    const source = vi.fn(() => Promise.resolve(indexed()));
    const c = mk(source);
    c.prime(`${A}#L2`);
    for (let i = 0; i < 50; i++) await c.lookup(req(`${A}#L${i}`, 2, 4));
    expect(source).toHaveBeenCalledTimes(1);
    expect(source).toHaveBeenCalledWith(`${A}#L2`, null);
  });

  it("does not need prime: the first lookup is the single request", async () => {
    const source = vi.fn(() => Promise.resolve(indexed()));
    const c = mk(source);
    await Promise.all([c.lookup(req(A, 2, 4)), c.lookup(req(A, 2, 4))]);
    await c.lookup(req(A, 2, 4));
    expect(source).toHaveBeenCalledTimes(1);
  });

  it("maps occurrences to definition, abstain, external and no-symbol", async () => {
    const c = mk(() => Promise.resolve(indexed()));
    expect(await c.lookup(req(A, 2, 4))).toMatchObject({ ok: true, target: { path: "b.py", line: 7, start: 4 } });
    expect(await c.lookup(req(A, 3, 0))).toMatchObject({ ok: true, status: "abstain" });
    expect(await c.lookup(req(A, 4, 0))).toMatchObject({ ok: true, status: "external" });
    expect(await c.lookup(req(A, 9, 0))).toMatchObject({ ok: true, status: "no-symbol" });
    expect(await c.lookup(req(A, 2, 9))).toMatchObject({ ok: true, status: "no-symbol" }); // end is exclusive
  });

  it("unindexed is an outcome, unavailable is a failure, and neither is retried", async () => {
    const un = vi.fn(() => Promise.resolve<ShardResult>({ status: "unindexed" }));
    const a = mk(un);
    expect(await a.lookup(req(A, 2, 4))).toEqual({ ok: true, status: "unindexed" });
    expect(await a.lookup(req(A, 2, 4))).toEqual({ ok: true, status: "unindexed" });
    expect(un).toHaveBeenCalledTimes(1);

    const bad = vi.fn(() => Promise.resolve<ShardResult>({ status: "unavailable" }));
    const b = mk(bad);
    expect(await b.lookup(req(A, 2, 4))).toEqual({ ok: false, reason: "unavailable" });
    expect(await b.lookup(req(A, 2, 4))).toEqual({ ok: false, reason: "unavailable" });
    expect(bad).toHaveBeenCalledTimes(1);
  });

  it("a rejecting or throwing source is unavailable", async () => {
    const rej = mk(() => Promise.reject(new Error("x")));
    expect(await rej.lookup(req(A, 2, 4))).toEqual({ ok: false, reason: "unavailable" });
    const thr = mk(() => {
      throw new Error("sync");
    });
    expect(await thr.lookup(req(A, 2, 4))).toEqual({ ok: false, reason: "unavailable" });
  });

  it("a non-blob page is unavailable and asks nothing", async () => {
    const source = vi.fn(() => Promise.resolve(indexed()));
    const c = mk(source);
    expect(await c.lookup(req("https://github.com/o/r", 2, 4))).toEqual({ ok: false, reason: "unavailable" });
    c.prime("https://github.com/o/r");
    expect(source).not.toHaveBeenCalled();
  });

  it("a route change drops the shard: the next route asks again and never uses the old shard", async () => {
    const other: DefShard = { ...sampleShard("b.py"), flags: Uint8Array.of(FLAG_ABSTAIN, FLAG_ABSTAIN, FLAG_ABSTAIN) };
    other.targets = new Uint32Array(9);
    const source = vi.fn((href: string) => Promise.resolve(href.startsWith(A) ? indexed() : indexed(other)));
    const c = mk(source);
    expect(await c.lookup(req(A, 2, 4))).toMatchObject({ ok: true, target: { path: "b.py" } });
    expect(await c.lookup(req(B, 2, 4))).toMatchObject({ ok: true, status: "abstain" });
    expect(source).toHaveBeenCalledTimes(2);
    // back to A: the dropped shard is not kept around, so it is requested again
    await c.lookup(req(A, 2, 4));
    expect(source).toHaveBeenCalledTimes(3);
  });

  it("drop() releases the shard at once (navigation), and the route is requested again on next use", async () => {
    const source = vi.fn(() => Promise.resolve(indexed()));
    const c = mk(source);
    await c.lookup(req(A, 2, 4));
    c.drop();
    expect(source).toHaveBeenCalledTimes(1);
    await c.lookup(req(A, 2, 4));
    expect(source).toHaveBeenCalledTimes(2);
  });

  it("a stale reply that arrives after navigation is never used for the new route", async () => {
    const dA = deferred();
    const dB = deferred();
    const source = vi.fn((href: string) => (href.startsWith(A) ? dA.promise : dB.promise));
    const c = mk(source);
    c.prime(A);
    const waitingOnA = c.lookup(req(A, 2, 4));
    c.drop(); // soft navigation
    c.prime(B);
    dA.resolve(indexed()); // A's reply arrives late, carrying a definition at line 2
    dB.resolve({ status: "unindexed" });
    expect(await waitingOnA).toEqual({ ok: false, reason: "unavailable" }); // the click on A is not answered after leaving A
    expect(await c.lookup(req(B, 2, 4))).toEqual({ ok: true, status: "unindexed" });
  });

  it("a request that never settles leaves the click pending: no timer, no second request", async () => {
    const source = vi.fn(() => new Promise<ShardResult>(() => undefined));
    const timers = [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
    const c = mk(source);
    let settled = false;
    void c.lookup(req(A, 2, 4)).then(() => {
      settled = true;
    });
    void c.lookup(req(A, 2, 4));
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(source).toHaveBeenCalledTimes(1);
    for (const t of timers) expect(t).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("answers a lookup in a shard of 200k occurrences by a binary search: O(log n) column reads, no per-click source call", async () => {
    const n = 200_000;
    const occ = new Uint32Array(3 * n);
    const targets = new Uint32Array(3 * n);
    for (let i = 0; i < n; i++) {
      occ.set([1 + Math.floor(i / 20), (i % 20) * 5, (i % 20) * 5 + 4], 3 * i);
      targets.set([1, 1 + (i % 100), 0], 3 * i);
    }
    // The "far below 1 ms on average" bound was a proxy for "a lookup is a binary search, not a scan": count the reads of the
    // occurrence column instead (throwing past the cap, so a scan fails at once rather than after 200k reads per lookup).
    const maxReadsPerLookup = 3 * (Math.ceil(Math.log2(n)) + 1);
    let reads = 0;
    let cap = Number.POSITIVE_INFINITY;
    const counted = new Proxy(occ, {
      get(target, prop) {
        if (typeof prop === "string" && /^\d+$/.test(prop) && ++reads > cap)
          throw new Error(`more than ${maxReadsPerLookup} occurrence reads for one lookup: not a binary search`);
        return Reflect.get(target, prop);
      },
    });
    const big: DefShard = { paths: ["a.py", "b.py"], occ: counted, targets, flags: new Uint8Array(n) };
    const source = vi.fn(() => Promise.resolve(indexed(big)));
    const c = mk(source);
    await c.lookup(req(A, 1, 0)); // load
    const rounds = 2000;
    let worst = 0;
    for (let i = 0; i < rounds; i++) {
      const line = 1 + ((i * 7919) % 10_000);
      const start = ((i * 13) % 20) * 5;
      const k = (line - 1) * 20 + start / 5; // the occurrence that covers this position
      reads = 0;
      cap = maxReadsPerLookup;
      const r = await c.lookup(req(A, line, start));
      worst = Math.max(worst, reads);
      expect(r).toMatchObject({ ok: true, target: { path: "b.py", line: 1 + (k % 100), start: 0 } });
    }
    expect(worst).toBeLessThanOrEqual(maxReadsPerLookup);
    expect(source).toHaveBeenCalledTimes(1);
  });
});

describe("shard client: a partial index", () => {
  const incomplete: ShardResult = { status: "incomplete", identity: { sha: "a".repeat(40), path: "a.py" } };

  it("answers every lookup as incomplete with the identity, never as no-symbol or unindexed", async () => {
    const source = vi.fn(() => Promise.resolve(incomplete));
    const c = mk(source);
    for (const [line, start] of [
      [2, 4],
      [9, 0],
    ] as const)
      expect(await c.lookup(req(A, line, start))).toEqual({
        ok: true,
        status: "incomplete",
        identity: { sha: "a".repeat(40), path: "a.py" },
      });
    expect(source).toHaveBeenCalledTimes(1);
  });
});
