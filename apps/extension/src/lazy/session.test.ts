import { describe, expect, it } from "vitest";
import { createSession, MAX_JUMPS, type PanelPort, type SessionClient, type SessionResult } from "./session";
import type { UsagesResult } from "./usagesClient";

// MOCK/UNIT ONLY. The panel and the client are fakes written here; nothing says anything about the real panel, worker, browser or page.

const SHA = "0123456789abcdef0123456789abcdef01234567";
const TARGET = { path: "src/decl.ts", line: 7, start: 9 };
const USAGES: UsagesResult = {
  status: "usages",
  state: "usages",
  total: 0,
  page: 0,
  rows: [],
  identity: { sha: SHA, path: TARGET.path },
};

type Call = { kind: "render"; result: UsagesResult } | { kind: "close" } | { kind: "focus" };
const fakePanel = () => {
  const calls: Call[] = [];
  const panel: PanelPort = {
    render: (result) => calls.push({ kind: "render", result }),
    close: () => calls.push({ kind: "close" }),
    focusRegion: () => calls.push({ kind: "focus" }),
  };
  return { panel, calls };
};

const fakeClient = (hint: { sha: string; path: string } | null = { sha: SHA, path: "src/use.ts" }) => {
  const pending: { resolve: (r: SessionResult) => void; signal: AbortSignal }[] = [];
  const client: SessionClient = {
    readHint: () => hint,
    usages: (args) => new Promise<SessionResult>((resolve) => pending.push({ resolve, signal: args.signal })),
  };
  return { client, pending };
};

const setup = (hint?: { sha: string; path: string } | null) => {
  const p = fakePanel();
  const c = fakeClient(hint);
  const session = createSession({ route: "r1", panel: p.panel, client: c.client, now: () => 42 });
  return { ...p, ...c, session };
};

describe("session", () => {
  it("[mock port] renders a usages result for the current route and records ready", async () => {
    const t = setup();
    const done = t.session.lookupUsages(TARGET);
    expect(t.session.state).toEqual({ kind: "loading" });
    t.pending[0]?.resolve(USAGES);
    await done;
    expect(t.calls).toEqual([{ kind: "render", result: USAGES }]);
    expect(t.session.state).toEqual({ kind: "ready", status: "usages" });
  });

  it("[mock port] a route change aborts the in-flight lookup, closes the panel and drops the late result", async () => {
    const t = setup();
    const done = t.session.lookupUsages(TARGET);
    t.session.onRouteChange("r2");
    expect(t.pending[0]?.signal.aborted).toBe(true);
    expect(t.calls).toEqual([{ kind: "close" }]);
    t.pending[0]?.resolve(USAGES);
    await done;
    expect(t.calls).toEqual([{ kind: "close" }]); // no render of the old route's rows
    expect(t.session.state).toEqual({ kind: "idle" });
  });

  it("[mock port] a null hint is needs-reload and the client is never asked", async () => {
    const t = setup(null);
    await t.session.lookupUsages(TARGET);
    expect(t.pending).toHaveLength(0);
    expect(t.session.state).toEqual({ kind: "needs-reload", at: 42 });
    expect(t.calls).toEqual([{ kind: "close" }]);
  });

  it.each(["stale", "identity-unverifiable"] as const)(
    "[mock port] a %s result is the stale state with no render",
    async (status) => {
      const t = setup();
      const done = t.session.lookupUsages(TARGET);
      t.pending[0]?.resolve({ status });
      await done;
      expect(t.session.state).toEqual({ kind: "stale", at: 42 });
      expect(t.calls).toEqual([{ kind: "close" }]);
    },
  );

  it("[mock port] unindexed and unavailable are rendered, not stale", async () => {
    const t = setup();
    const a = t.session.lookupUsages(TARGET);
    t.pending[0]?.resolve({ status: "unindexed" });
    await a;
    const b = t.session.lookupUsages(TARGET);
    t.pending[1]?.resolve({ status: "unavailable" });
    await b;
    expect(t.calls).toEqual([
      { kind: "render", result: { status: "unindexed" } },
      { kind: "render", result: { status: "unavailable" } },
    ]);
    expect(t.session.state).toEqual({ kind: "ready", status: "unavailable" });
  });

  it("[mock port] a client that throws is unavailable", async () => {
    const p = fakePanel();
    const session = createSession({
      route: "r1",
      panel: p.panel,
      client: {
        readHint: () => ({ sha: SHA, path: "p" }),
        usages: () => Promise.reject(new Error("closed")),
      },
    });
    await session.lookupUsages(TARGET);
    expect(p.calls).toEqual([{ kind: "render", result: { status: "unavailable" } }]);
  });

  it("[mock port] a newer lookup aborts the older one and only the newer result renders", async () => {
    const t = setup();
    const first = t.session.lookupUsages(TARGET);
    const second = t.session.lookupUsages(TARGET, 1);
    expect(t.pending[0]?.signal.aborted).toBe(true);
    t.pending[0]?.resolve({ ...USAGES, page: 0 });
    t.pending[1]?.resolve({ ...USAGES, page: 1 });
    await Promise.all([first, second]);
    expect(t.calls).toEqual([{ kind: "render", result: { ...USAGES, page: 1 } }]);
  });

  it("[mock port] the same route is not a change; destroy aborts, closes, drops late results and is idempotent", async () => {
    const t = setup();
    const done = t.session.lookupUsages(TARGET);
    t.session.onRouteChange("r1");
    expect(t.pending[0]?.signal.aborted).toBe(false);
    expect(t.calls).toEqual([]);
    t.session.destroy();
    t.session.destroy();
    expect(t.pending[0]?.signal.aborted).toBe(true);
    expect(t.calls).toEqual([{ kind: "close" }]);
    t.pending[0]?.resolve(USAGES);
    await done;
    await t.session.lookupUsages(TARGET);
    t.session.onRouteChange("r9");
    expect(t.pending).toHaveLength(1);
    expect(t.calls).toEqual([{ kind: "close" }]);
  });

  it("[mock port] jumps pop last-in first-out, keep only the newest 20, and are cleared by a route change", () => {
    const t = setup();
    for (let i = 1; i <= MAX_JUMPS + 3; i++) t.session.pushJump({ line: i, start: 0 });
    expect(t.session.back()).toEqual({ line: 23, start: 0 });
    for (let i = 0; i < MAX_JUMPS - 1; i++) t.session.back();
    expect(t.session.back()).toBeUndefined(); // 20 kept: 23 down to 4 popped, lines 1..3 were dropped
    t.session.pushJump({ line: 5, start: 1 });
    t.session.onRouteChange("r2");
    expect(t.session.back()).toBeUndefined();
  });

  it("[mock port] the oldest jump kept is line 4 after 23 pushes", () => {
    const t = setup();
    for (let i = 1; i <= 23; i++) t.session.pushJump({ line: i, start: 0 });
    const popped: number[] = [];
    for (let p = t.session.back(); p !== undefined; p = t.session.back()) popped.push(p.line);
    expect(popped).toHaveLength(20);
    expect(popped.at(-1)).toBe(4);
  });

  it("[mock port] stores a copy of the pushed position and never touches the panel", () => {
    const t = setup();
    const pos = { line: 3, start: 2 };
    t.session.pushJump(pos);
    pos.line = 99;
    expect(t.session.back()).toEqual({ line: 3, start: 2 });
    expect(t.calls).toEqual([]);
  });
});
