import { describe, expect, it } from "vitest";
import type { ApiResult, GithubApi, Head } from "../refResolver";
import { type CallBudget, type CallRefusal, createCallBudget } from "./callBudget";
import { type CallGate, coalescedApi, createTipCoalescer, type DeadlineTimer } from "./tipReads";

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

/** A timer driven by hand: nothing fires unless the test says so, and it counts what is armed. */
function manualTimer() {
  const pending = new Map<number, () => void>();
  let next = 0;
  const timer: DeadlineTimer = (_ms, fire) => {
    const id = next++;
    pending.set(id, fire);
    return () => {
      pending.delete(id);
    };
  };
  return {
    timer,
    armed: (): number => pending.size,
    fireAll: (): void => {
      for (const [id, fire] of [...pending]) {
        pending.delete(id);
        fire();
      }
    },
  };
}

describe("createTipCoalescer: a hung read", () => {
  const expire = (): string => "TIMED-OUT";

  it("arms a deadline only while a read is in flight and clears it when the read settles", async () => {
    const t = manualTimer();
    const c = createTipCoalescer({ timer: t.timer });
    const s = server();
    expect(t.armed()).toBe(0);
    const p = c.read("k", c.arrive(), s.run, undefined, expire);
    expect(t.armed()).toBe(1);
    s.settle(0);
    expect(await p).toBe("A");
    expect(t.armed()).toBe(0); // nothing left armed: no idle timer
  });

  it("arms nothing for a read without an expiry", async () => {
    const t = manualTimer();
    const c = createTipCoalescer({ timer: t.timer });
    const s = server();
    const p = c.read("k", c.arrive(), s.run);
    expect(t.armed()).toBe(0);
    s.settle(0);
    await p;
  });

  it("fails the holders closed at the deadline, releases the waiters to a fresh follow-up read, and drops the late settle", async () => {
    const t = manualTimer();
    const c = createTipCoalescer({ timer: t.timer });
    const s = server();
    const tickets = [c.arrive(), c.arrive()];
    const holders = tickets.map((tk) => c.read("k", tk, s.run, undefined, expire)); // both join the one read; it hangs
    s.push("B");
    const waiters = [1, 2, 3].map(() => c.read("k", c.arrive(), s.run, undefined, expire)); // arrived after: wait for a follow-up
    expect(s.count()).toBe(1);
    t.fireAll();
    expect(await Promise.all(holders)).toEqual(["TIMED-OUT", "TIMED-OUT"]); // never a success
    await flush();
    expect(s.count()).toBe(2); // the waiters share ONE fresh read, issued after the abandoned one
    s.settle(0); // the abandoned read answers late, with the tip it saw (A)
    s.settle(1);
    expect(await Promise.all(waiters)).toEqual(["B", "B", "B"]); // the late A satisfied no one
    expect(t.armed()).toBe(0);
  });

  it("frees the key at the deadline: a later request starts its own read instead of waiting behind the hung one", async () => {
    const t = manualTimer();
    const c = createTipCoalescer({ timer: t.timer });
    const s = server();
    const hung = c.read("k", c.arrive(), s.run, undefined, expire);
    t.fireAll();
    expect(await hung).toBe("TIMED-OUT");
    s.push("B");
    const later = c.read("k", c.arrive(), s.run, undefined, expire);
    expect(s.count()).toBe(2);
    s.settle(1);
    expect(await later).toBe("B");
    s.settle(0); // the abandoned read settles late: nothing is waiting for it
  });

  it("a read that settles first is not disturbed by its own deadline", async () => {
    const t = manualTimer();
    const c = createTipCoalescer({ timer: t.timer });
    const s = server();
    const p = c.read("k", c.arrive(), s.run, undefined, expire);
    s.settle(0);
    expect(await p).toBe("A");
    t.fireAll(); // nothing armed: a stray fire cannot rewrite the answer
    expect(await p).toBe("A");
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

  it("does not share a read between the same NAME with different repository ids (rename and name reuse)", async () => {
    const c = createTipCoalescer();
    const before = fake(42);
    const reused = fake(43); // the name "o/r" now belongs to another repository
    const a = coalescedApi(before.api, c, c.arrive());
    const b = coalescedApi(reused.api, c, c.arrive());
    await Promise.all([a.repoId("o", "r"), b.repoId("o", "r")]);
    await Promise.all([a.matchingHeads("o", "r", "main"), b.matchingHeads("o", "r", "main")]);
    expect(before.heads()).toBe(1);
    expect(reused.heads()).toBe(1); // keyed by the name alone, b would have taken a's read and this would be 0
  });

  it("shares a read between two different names of the same repository id", async () => {
    const c = createTipCoalescer();
    const f = fake(42);
    const a = coalescedApi(f.api, c, c.arrive());
    const b = coalescedApi(f.api, c, c.arrive());
    await Promise.all([a.repoId("old-owner", "old-name"), b.repoId("new-owner", "new-name")]);
    await Promise.all([
      a.matchingHeads("old-owner", "old-name", "main"),
      b.matchingHeads("new-owner", "new-name", "main"),
    ]);
    expect(f.heads()).toBe(1); // keyed by the name, this would be 2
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

describe("coalescedApi with a call gate", () => {
  type Page = ApiResult<{ heads: Head[]; complete: boolean }>;
  const OK_PAGE: Page = { ok: true as const, value: { heads: [], complete: true } };
  const BIG = 1_000_000;

  /** An API that counts every call; its branch-list reads are answered at once, or held until `release` when `hold` is set. */
  function counting(hold = false) {
    const calls = { total: 0, heads: 0 };
    const held: (() => void)[] = [];
    const answer: Page = OK_PAGE;
    const api: GithubApi = {
      repoId: async () => {
        calls.total++;
        return { ok: true as const, value: 42 };
      },
      isCommit: async () => {
        calls.total++;
        return { ok: true as const, value: false };
      },
      matchingHeads: () => {
        calls.total++;
        calls.heads++;
        if (!hold) return Promise.resolve(answer);
        return new Promise<Page>((res) => {
          held.push(() => res(answer));
        });
      },
      matchingTags: async () => {
        calls.total++;
        return OK_PAGE;
      },
      pin: () => undefined,
    };
    return { api, calls, release: (i: number) => held[i]?.() };
  }

  function gateFor(budget: CallBudget, tab: string): CallGate & { reasons: CallRefusal[] } {
    const reasons: CallRefusal[] = [];
    return {
      budget,
      tab,
      refused: (r) => {
        reasons.push(r);
      },
      reasons,
    };
  }

  it("charges one unit per call to the request's tab, never makes a refused call and records the real reason", async () => {
    const budget = createCallBudget({ now: () => 1, maxCallsPerTab: 2, maxCallsPerWindow: BIG, maxCallsPerHour: BIG });
    const c = createTipCoalescer();
    const f = counting();
    const gate = gateFor(budget, "a");
    const api = coalescedApi(f.api, c, c.arrive(), gate);
    expect((await api.repoId("o", "r")).ok).toBe(true);
    expect((await api.matchingTags("o", "r", "main")).ok).toBe(true);
    expect(await api.isCommit("o", "r", "a".repeat(40))).toEqual({ ok: false, reason: "rate-limited" }); // the resolver sees a typed failure
    expect(gate.reasons).toEqual(["too-many-requests"]); // the reply says why
    expect(f.calls.total).toBe(2); // the third call was never made
  });

  it("does not charge a request that joins a read in flight; the creator of the read pays once", async () => {
    const budget = createCallBudget({ now: () => 1, maxCallsPerTab: 1, maxCallsPerWindow: BIG, maxCallsPerHour: BIG });
    const c = createTipCoalescer();
    const f = counting();
    const tickets = [c.arrive(), c.arrive(), c.arrive()];
    const apis = ["a", "b", "c"].map((tab, i) => {
      const api = coalescedApi(f.api, c, tickets[i] ?? 0, gateFor(budget, tab));
      api.pin("o", "r", 42);
      return api;
    });
    const answers = await Promise.all(apis.map((api) => api.matchingHeads("o", "r", "main")));
    expect(answers.every((a) => a.ok)).toBe(true);
    expect(f.calls.heads).toBe(1);
    expect(budget.charge("b", 1)).toBeUndefined(); // b and c joined and spent nothing
    expect(budget.charge("c", 1)).toBeUndefined();
    expect(budget.charge("a", 1)).toBe("too-many-requests"); // a paid for the read
  });

  it("charges the creator of a follow-up read when it schedules it, and sends nothing if a cool-down started meanwhile", async () => {
    const budget = createCallBudget({
      now: () => 1,
      maxCallsPerTab: BIG,
      maxCallsPerWindow: BIG,
      maxCallsPerHour: BIG,
    });
    const c = createTipCoalescer();
    const f = counting(true);
    const first = coalescedApi(f.api, c, c.arrive(), gateFor(budget, "a"));
    first.pin("o", "r", 42);
    const one = first.matchingHeads("o", "r", "main"); // issued
    const late = coalescedApi(f.api, c, c.arrive(), gateFor(budget, "b"));
    late.pin("o", "r", 42);
    const two = late.matchingHeads("o", "r", "main"); // arrived after: waits for a follow-up, paid for by b now
    budget.observe({ limited: true, retryAfterMs: 10_000 }); // the first read's answer started a cool-down
    await flush();
    expect(f.calls.heads).toBe(1);
    f.release(0);
    await one;
    expect(await two).toEqual({ ok: false, reason: "rate-limited" });
    expect(f.calls.heads).toBe(1); // the follow-up was never sent
  });

  it("a hung tip read fails its holder closed as `error`, stays charged, and the follow-up is charged to its creator", async () => {
    const budget = createCallBudget({ now: () => 1, maxCallsPerTab: 1, maxCallsPerWindow: BIG, maxCallsPerHour: BIG });
    const t = manualTimer();
    const c = createTipCoalescer({ timer: t.timer });
    const f = counting(true);
    const first = coalescedApi(f.api, c, c.arrive(), gateFor(budget, "a"));
    first.pin("o", "r", 42);
    const one = first.matchingHeads("o", "r", "main"); // hangs
    const late = coalescedApi(f.api, c, c.arrive(), gateFor(budget, "b"));
    late.pin("o", "r", 42);
    const two = late.matchingHeads("o", "r", "main");
    t.fireAll();
    expect(await one).toEqual({ ok: false, reason: "error" }); // typed, no URL text, never a success
    await flush();
    expect(f.calls.heads).toBe(2); // the waiter got a fresh read
    f.release(0); // the abandoned read answers late: dropped
    f.release(1);
    expect((await two).ok).toBe(true);
    expect(budget.charge("a", 1)).toBe("too-many-requests"); // the abandoned call was made, so it stays charged
    expect(budget.charge("b", 1)).toBe("too-many-requests"); // and b paid for its follow-up
  });

  it("starts the fallback cool-down when a call is answered rate-limited without a time", async () => {
    const budget = createCallBudget({ now: () => 1 });
    const c = createTipCoalescer();
    const limitedApi: GithubApi = {
      ...counting().api,
      matchingTags: async () => ({ ok: false as const, reason: "rate-limited" as const }),
    };
    const api = coalescedApi(limitedApi, c, c.arrive(), gateFor(budget, "a"));
    expect(await api.matchingTags("o", "r", "main")).toEqual({ ok: false, reason: "rate-limited" });
    expect(budget.cooling()).toBe(true);
  });
});
