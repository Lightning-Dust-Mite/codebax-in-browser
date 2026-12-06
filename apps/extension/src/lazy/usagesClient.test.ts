import { describe, expect, it, vi } from "vitest";
import { type MockChunkPort, mockChunkPort } from "../../tests/support/mockChunkPort";
import { USAGES_PAGE_SIZE, type UsageRow } from "../usagesMessages";
import type { ChunkRequest } from "./port";
import { requestUsages, type UsagesArgs, type UsagesResult } from "./usagesClient";

// Every test here runs against the MOCK port (tests/support/mockChunkPort.ts): replies are built by the test, not by the service worker.
// Nothing below says anything about the real worker, a real browser or a real page: MOCK/UNIT ONLY.

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const HREF = "https://github.com/o/r/blob/main/src/use.ts";
const DECL = "src/decl.ts";
const ROUTE = "route-1";

const args = (over: Partial<UsagesArgs> = {}): UsagesArgs => ({
  href: HREF,
  hint: { sha: SHA, path: "src/use.ts" },
  target: { path: DECL, line: 7, start: 9 },
  page: 0,
  route: ROUTE,
  ...over,
});

const row = (i: number): UsageRow => ({ path: "src/u.ts", line: i + 1, start: 2, end: 5 });
const rows = (n: number, from = 0): UsageRow[] => Array.from({ length: n }, (_, i) => row(from + i));
const reply = (over: Record<string, unknown> = {}) => ({
  ok: true,
  status: "usages",
  sha: SHA,
  path: DECL,
  state: "usages",
  total: 3,
  page: 0,
  rows: rows(3),
  ...over,
});

const same = () => ROUTE;
const run = (port: MockChunkPort, a: UsagesArgs = args(), route: () => string = same) => requestUsages(port, a, route);
const UNAVAILABLE: UsagesResult = { status: "unavailable" };

describe("usages client", () => {
  it("[mock port] a usages result carries exactly the replied {sha, declaring path}, frozen", async () => {
    const r = await run(mockChunkPort(() => reply()));
    if (r.status !== "usages") throw new Error("expected usages");
    expect(r.identity).toEqual({ sha: SHA, path: DECL });
    expect(Object.keys(r.identity)).toEqual(["sha", "path"]);
    expect(Object.isFrozen(r.identity)).toBe(true);
  });

  it("[mock port] sends exactly the seven keys, with observed from the hint and path/line/start from the target", async () => {
    const port = mockChunkPort(() => reply());
    await run(port, args({ page: 2 }));
    expect(port.sent).toEqual([{ kind: "usages", href: HREF, observed: SHA, path: DECL, line: 7, start: 9, page: 2 }]);
    expect(Object.keys(port.sent[0] as object).sort()).toEqual(
      ["href", "kind", "line", "observed", "page", "path", "start"].sort(),
    );
  });

  it("[mock port] hands the worker request to the handler only after the real parser accepted it", async () => {
    const seen: ChunkRequest[] = [];
    const port = mockChunkPort((r) => {
      seen.push(r);
      return reply({ total: 0, state: "none", rows: [] });
    });
    await run(port);
    expect(seen).toEqual([{ kind: "usages", href: HREF, observed: SHA, path: DECL, line: 7, start: 9, page: 0 }]);
  });

  it("[mock port] returns the rows of a `usages` reply", async () => {
    const port = mockChunkPort(() => reply());
    expect(await run(port)).toMatchObject({ status: "usages", state: "usages", total: 3, page: 0, rows: rows(3) });
  });

  it("[mock port] `partial` keeps its rows and says partial (never presented as complete)", async () => {
    const port = mockChunkPort(() => reply({ state: "partial", total: 2, rows: rows(2) }));
    expect(await run(port)).toMatchObject({ status: "usages", state: "partial", total: 2, page: 0, rows: rows(2) });
  });

  it("[mock port] `none` is a usages result with no rows and total 0", async () => {
    const port = mockChunkPort(() => reply({ state: "none", total: 0, rows: [] }));
    expect(await run(port)).toMatchObject({ status: "usages", state: "none", total: 0, page: 0, rows: [] });
  });

  it("[mock port] `unknown` is a usages result with no rows, distinct from `none`", async () => {
    const port = mockChunkPort(() => reply({ state: "unknown", total: 0, rows: [] }));
    expect(await run(port)).toMatchObject({ status: "usages", state: "unknown", total: 0, page: 0, rows: [] });
  });

  it.each([
    ["none with a row and a count", { state: "none", total: 1, rows: rows(1) }],
    ["none with a row", { state: "none", total: 0, rows: rows(1) }],
    ["unknown with a row and a count", { state: "unknown", total: 1, rows: rows(1) }],
    ["usages with zero total", { state: "usages", total: 0, rows: [] }],
    ["an unlisted state", { state: "complete" }],
    ["fewer rows than the page holds", { total: 3, rows: rows(2) }],
    ["an extra key", { extra: 1 }],
  ])("[mock port] refuses a reply with %s (unavailable, no rows)", async (_n, over) => {
    const port = mockChunkPort(() => reply(over));
    expect(await run(port)).toEqual(UNAVAILABLE);
  });

  it("[mock port] refuses a reply whose sha is not the displayed commit", async () => {
    const port = mockChunkPort(() => reply({ sha: OTHER_SHA }));
    expect(await run(port)).toEqual(UNAVAILABLE);
  });

  it.each([
    ["another file", "src/other.ts"],
    ["a suffix of the target", "x/src/decl.ts"],
    ["a prefix of the target", "src/decl.t"],
    ["a case-folded target", "SRC/decl.ts"],
    ["the displayed file instead of the declaring one", "src/use.ts"],
    ["longer than the target with the target as a prefix (.tsx)", "src/decl.tsx"],
    ["longer than the target with the target as a prefix (.bak)", "src/decl.ts.bak"],
  ])("[mock port] refuses a reply whose path is %s", async (_n, p) => {
    const port = mockChunkPort(() => reply({ path: p }));
    expect(await run(port)).toEqual(UNAVAILABLE);
  });

  it("[mock port] refuses a reply echoing another page index", async () => {
    const port = mockChunkPort(() => reply({ page: 0, total: 25, rows: rows(USAGES_PAGE_SIZE) }));
    expect(await run(port, args({ page: 1 }))).toEqual(UNAVAILABLE);
  });

  it("[mock port] refuses a reply echoing a later page than the one asked (request 0, reply 1)", async () => {
    const port = mockChunkPort(() => reply({ page: 1, total: 25, rows: rows(5, 20) }));
    expect(await run(port, args({ page: 0 }))).toEqual(UNAVAILABLE);
  });

  it("[mock port] a `stale` failure is the non-navigating stale result", async () => {
    const port = mockChunkPort(() => ({ ok: false, reason: "stale" }));
    expect(await run(port)).toEqual({ status: "stale" });
  });

  it.each([
    "identity-unverifiable",
    "unsupported-language",
    "forbidden",
    "rate-limited",
    "too-many-requests",
    "unavailable",
  ])("[mock port] the %s failure is unavailable", async (reason) => {
    const port = mockChunkPort(() => ({ ok: false, reason }));
    expect(await run(port)).toEqual(UNAVAILABLE);
  });

  it("[mock port] `too-large` is never produced by this query: unavailable", async () => {
    const port = mockChunkPort(() => ({ ok: false, reason: "too-large" }));
    expect(await run(port)).toEqual(UNAVAILABLE);
  });

  it("[mock port] an unindexed reply is the unindexed result", async () => {
    const port = mockChunkPort(() => ({ ok: true, status: "unindexed" }));
    expect(await run(port)).toEqual({ status: "unindexed" });
  });

  it.each([undefined, null, "usages", 7, [], {}, { ok: true }, { ok: true, status: "indexed" }])(
    "[mock port] refuses the malformed reply %j",
    async (bad) => {
      const port = mockChunkPort(() => bad);
      expect(await run(port)).toEqual(UNAVAILABLE);
    },
  );

  it("[mock port] a rejecting port is unavailable", async () => {
    const port = mockChunkPort(() => Promise.reject(new Error("Receiving end does not exist.")));
    expect(await run(port)).toEqual(UNAVAILABLE);
  });

  it("[mock port] a throwing handler is unavailable", async () => {
    const port = mockChunkPort(() => {
      throw new Error("boom");
    });
    expect(await run(port)).toEqual(UNAVAILABLE);
  });

  it("[mock port] a port whose sendMessage throws synchronously is unavailable", async () => {
    const port = {
      sendMessage: () => {
        throw new Error("Extension context invalidated.");
      },
    };
    expect(await requestUsages(port, args(), same)).toEqual(UNAVAILABLE);
  });

  it("[mock port] drops a valid reply when the route changed during the await", async () => {
    let route = ROUTE;
    const port = mockChunkPort(() => {
      route = "route-2";
      return reply();
    });
    expect(await run(port, args(), () => route)).toEqual(UNAVAILABLE);
    expect(port.sent).toHaveLength(1);
  });

  it("[mock port] drops a stale and an unindexed reply too when the route changed", async () => {
    for (const r of [
      { ok: false, reason: "stale" },
      { ok: true, status: "unindexed" },
    ]) {
      let route = ROUTE;
      const port = mockChunkPort(() => {
        route = "route-2";
        return r;
      });
      expect(await run(port, args(), () => route)).toEqual(UNAVAILABLE);
    }
  });

  it("[mock port] sends nothing when the route already changed before the request", async () => {
    const handler = vi.fn(() => reply());
    const port = mockChunkPort(handler);
    expect(await run(port, args(), () => "route-2")).toEqual(UNAVAILABLE);
    expect(port.sent).toEqual([]);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ["line 0", { target: { path: DECL, line: 0, start: 9 } }],
    ["a negative start", { target: { path: DECL, line: 7, start: -1 } }],
    ["an unsafe path", { target: { path: "../etc/passwd", line: 7, start: 9 } }],
    ["a negative page", { page: -1 }],
    ["a page past the bound", { page: 4096 }],
    ["a href that is not a blob route", { href: "https://example.com/o/r/blob/main/a.ts" }],
    ["a hint that is not 40 hex", { hint: { sha: "abc", path: "src/use.ts" } }],
  ])("[mock port] sends nothing for %s", async (_n, over) => {
    const handler = vi.fn(() => reply());
    const port = mockChunkPort(handler);
    expect(await run(port, args(over))).toEqual(UNAVAILABLE);
    expect(port.sent).toEqual([]);
    expect(handler).not.toHaveBeenCalled();
  });

  it("[mock port] pages: each request names its own page and gets exactly that slice", async () => {
    const all = rows(25);
    const port = mockChunkPort((r) => {
      const page = (r as { page: number }).page;
      return reply({ state: "usages", total: 25, page, rows: all.slice(page * 20, page * 20 + 20) });
    });
    const first = await run(port, args({ page: 0 }));
    const second = await run(port, args({ page: 1 }));
    expect(first).toMatchObject({ status: "usages", state: "usages", total: 25, page: 0, rows: all.slice(0, 20) });
    expect(second).toMatchObject({ status: "usages", state: "usages", total: 25, page: 1, rows: all.slice(20) });
    expect(second.status === "usages" && second.rows).toHaveLength(5);
    expect(port.sent.map((m) => (m as { page: number }).page)).toEqual([0, 1]);
  });

  it("[mock port] never merges pages of different hints: a reply of the old commit is refused for a new hint", async () => {
    const all = rows(25);
    const port = mockChunkPort((r) => {
      const page = (r as { page: number }).page;
      return reply({ sha: SHA, total: 25, page, rows: all.slice(page * 20, page * 20 + 20) }); // always answers for the OLD commit
    });
    const first = await run(port, args({ page: 0 }));
    const second = await run(port, args({ page: 1, hint: { sha: OTHER_SHA, path: "src/use.ts" } }));
    expect(first.status).toBe("usages");
    expect(second).toEqual(UNAVAILABLE);
    expect((port.sent[1] as { observed: string }).observed).toBe(OTHER_SHA);
  });

  it("[mock port] compares against what was sent: hint.sha mutated in flight, reply echoing the new value is refused", async () => {
    const a = args();
    const port = mockChunkPort(() => {
      (a.hint as { sha: string }).sha = OTHER_SHA;
      return reply({ sha: OTHER_SHA });
    });
    expect(await run(port, a)).toEqual(UNAVAILABLE);
    expect((port.sent[0] as { observed: string }).observed).toBe(SHA);
  });

  it("[mock port] hint.sha mutated in flight, a reply echoing the sent value is still accepted", async () => {
    const a = args();
    const port = mockChunkPort(() => {
      (a.hint as { sha: string }).sha = OTHER_SHA;
      return reply({ sha: SHA });
    });
    expect((await run(port, a)).status).toBe("usages");
  });

  it("[mock port] target.path mutated in flight, reply echoing the new path is refused; the sent path is accepted", async () => {
    for (const [echo, status] of [
      ["src/changed.ts", "unavailable"],
      [DECL, "usages"],
    ] as const) {
      const a = args();
      const port = mockChunkPort(() => {
        a.target.path = "src/changed.ts";
        return reply({ path: echo });
      });
      expect((await run(port, a)).status).toBe(status);
      expect((port.sent[0] as { path: string }).path).toBe(DECL);
    }
  });

  it("[mock port] a throwing currentRoute is unavailable, before and after the await", async () => {
    const port = mockChunkPort(() => reply());
    const boom = () => {
      throw new Error("route reader failed");
    };
    expect(await run(port, args(), boom)).toEqual(UNAVAILABLE);
    expect(port.sent).toEqual([]);
    let calls = 0;
    const port2 = mockChunkPort(() => reply());
    expect(
      await run(port2, args(), () => {
        if (++calls > 1) throw new Error("late");
        return ROUTE;
      }),
    ).toEqual(UNAVAILABLE);
  });

  it("[mock port] a throwing getter on the arguments, or a null hint, is unavailable and sends nothing", async () => {
    const port = mockChunkPort(() => reply());
    const bad = args();
    Object.defineProperty(bad.target, "path", {
      get() {
        throw new Error("getter");
      },
    });
    expect(await run(port, bad)).toEqual(UNAVAILABLE);
    expect(await run(port, { ...args(), hint: null } as unknown as UsagesArgs)).toEqual(UNAVAILABLE);
    expect(await requestUsages(port, null as unknown as UsagesArgs, same)).toEqual(UNAVAILABLE);
    expect(port.sent).toEqual([]);
  });

  it("[mock port] a reply whose getters throw (Proxy) is unavailable", async () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("hostile");
        },
        ownKeys() {
          throw new Error("hostile");
        },
      },
    );
    const port = mockChunkPort(() => hostile);
    expect(await run(port)).toEqual(UNAVAILABLE);
  });
});
