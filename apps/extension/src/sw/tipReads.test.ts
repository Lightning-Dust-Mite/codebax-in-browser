import { describe, expect, it } from "vitest";
import type { GithubApi, Head } from "../refResolver";
import { coalescedApi, createTipCoalescer } from "./tipReads";

/** Lets every already-queued continuation run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

/**
 * A "server": every read answers with the tip as it was when the read was ISSUED (not when the test releases it), so a read that
 * started before a push can only ever report the old tip, and a caller handed it is told apart from one handed a newer read.
 */
function server() {
  let tip = "A";
  const reads: { tip: string; release: () => void }[] = [];
  return {
    run: (): Promise<string> =>
      new Promise<string>((res) => {
        const seen = tip;
        reads.push({ tip: seen, release: () => res(seen) });
      }),
    push: (t: string): void => {
      tip = t;
    },
    count: (): number => reads.length,
    settle: (i: number): void => {
      const r = reads[i];
      if (r === undefined) throw new Error(`read ${i} was never issued`);
      r.release();
    },
  };
}

describe("createTipCoalescer", () => {
  it("answers a lone request with one read and never reuses a settled read", async () => {
    const c = createTipCoalescer();
    const s = server();
    const first = c.read("k", c.arrive(), s.run);
    s.settle(0);
    expect(await first).toBe("A");
    s.push("B");
    const second = c.read("k", c.arrive(), s.run);
    expect(s.count()).toBe(2); // a completed read is not a memo
    s.settle(1);
    expect(await second).toBe("B");
  });

  it("lets requests that all arrived before a read was issued share that read", async () => {
    const c = createTipCoalescer();
    const s = server();
    const tickets = [c.arrive(), c.arrive(), c.arrive()];
    const answers = tickets.map((t) => c.read("k", t, s.run));
    expect(s.count()).toBe(1);
    s.settle(0);
    expect(await Promise.all(answers)).toEqual(["A", "A", "A"]);
  });

  it("never gives a request a read issued before it arrived: N late requests share ONE follow-up read, 2 reads in all", async () => {
    const c = createTipCoalescer();
    const s = server();
    const first = c.read("k", c.arrive(), s.run); // issued while the tip is A
    s.push("B");
    const late = [1, 2, 3, 4, 5].map(() => c.read("k", c.arrive(), s.run));
    expect(s.count()).toBe(1); // the follow-up waits until the old read has settled
    s.settle(0);
    expect(await first).toBe("A");
    await flush();
    expect(s.count()).toBe(2);
    s.settle(1);
    expect(await Promise.all(late)).toEqual(["B", "B", "B", "B", "B"]); // none of them saw the pre-arrival read
    expect(s.count()).toBe(2);
  });

  it("a request arriving after the follow-up was issued waits for a further read of its own", async () => {
    const c = createTipCoalescer();
    const s = server();
    const first = c.read("k", c.arrive(), s.run);
    s.push("B");
    const second = c.read("k", c.arrive(), s.run); // follow-up, to be issued after the first settles
    s.settle(0);
    await first;
    await flush();
    expect(s.count()).toBe(2); // the follow-up is in flight at tip B
    s.push("C");
    const third = c.read("k", c.arrive(), s.run); // arrived after the follow-up was issued
    expect(s.count()).toBe(2);
    s.settle(1);
    expect(await second).toBe("B");
    await flush();
    expect(s.count()).toBe(3);
    s.settle(2);
    expect(await third).toBe("C");
  });

  it("keeps different keys independent", async () => {
    const c = createTipCoalescer();
    const s = server();
    const one = c.read("a", c.arrive(), s.run);
    const two = c.read("b", c.arrive(), s.run);
    expect(s.count()).toBe(2);
    s.settle(0);
    s.settle(1);
    expect(await Promise.all([one, two])).toEqual(["A", "A"]);
  });

  it("does not let a rejected read poison the follow-up read", async () => {
    const c = createTipCoalescer();
    let n = 0;
    const run = (): Promise<string> => {
      n++;
      return n === 1 ? Promise.reject(new Error("first failed")) : Promise.resolve("ok");
    };
    const first = c.read("k", c.arrive(), run);
    const late = c.read("k", c.arrive(), run);
    await expect(first).rejects.toThrow("first failed");
    expect(await late).toBe("ok");
    expect(n).toBe(2);
  });

  it("turns a read that throws on start into a rejection and forgets it", async () => {
    const c = createTipCoalescer();
    await expect(
      c.read("k", c.arrive(), () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const s = server();
    const again = c.read("k", c.arrive(), s.run);
    s.settle(0);
    expect(await again).toBe("A");
  });
});

describe("coalescedApi", () => {
  function fake(id: number) {
    let heads = 0;
    const api: GithubApi = {
      repoId: async () => ({ ok: true as const, value: id }),
      isCommit: async () => ({ ok: true as const, value: false }),
      matchingHeads: async () => {
        heads++;
        return { ok: true as const, value: { heads: [] as Head[], complete: true } };
      },
      matchingTags: async () => ({ ok: true as const, value: { heads: [] as Head[], complete: true } }),
      pin: () => undefined,
    };
    return { api, heads: () => heads };
  }

  it("keys a branch-list read on the repository id: two spellings of one repository share it, another repository does not", async () => {
    const c = createTipCoalescer();
    const f = fake(42);
    const other = fake(43);
    const tickets = [c.arrive(), c.arrive(), c.arrive()];
    const a = coalescedApi(f.api, c, tickets[0] ?? 0);
    const b = coalescedApi(f.api, c, tickets[1] ?? 0);
    const x = coalescedApi(other.api, c, tickets[2] ?? 0);
    await Promise.all([a.repoId("o", "r"), b.repoId("O", "R"), x.repoId("o", "r2")]);
    await Promise.all([
      a.matchingHeads("o", "r", "main"),
      b.matchingHeads("O", "R", "main"),
      x.matchingHeads("o", "r2", "main"),
    ]);
    expect(f.heads()).toBe(1);
    expect(other.heads()).toBe(1);
  });

  it("keys on the exact prefix and learns the id from pin; with no known id the read passes through untouched", async () => {
    const c = createTipCoalescer();
    const f = fake(42);
    const tickets = [c.arrive(), c.arrive()];
    const a = coalescedApi(f.api, c, tickets[0] ?? 0);
    const b = coalescedApi(f.api, c, tickets[1] ?? 0);
    a.pin("o", "r", 42);
    b.pin("o", "r", 42);
    await Promise.all([a.matchingHeads("o", "r", "main"), b.matchingHeads("o", "r", "dev")]);
    expect(f.heads()).toBe(2); // different prefixes are different reads
    const g = fake(42);
    const p = coalescedApi(g.api, c, c.arrive());
    const q = coalescedApi(g.api, c, c.arrive());
    await Promise.all([p.matchingHeads("o", "r", "main"), q.matchingHeads("o", "r", "main")]); // no id yet: no coalescing
    expect(g.heads()).toBe(2);
  });
});
