import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { idbTokenStore } from "../cloud/cloudClient";
import { idbOptInStore } from "../cloud/cloudOptIn";
import { type CloudDefinition, createCloudDefinition } from "./swCloudRoute";

// MOCK tests: the Cloud definition lookup runs over a fake IndexedDB and a fake server; no real origin is contacted.
const SHA = "a".repeat(40);
const PATTERN = "https://api.example.test/*";
const ORIGIN = "https://api.example.test";
const Q = { repoId: 42, sha: SHA, path: "src/a.ts", line: 3, col: 4 };
const OK_BODY = {
  state: "ok",
  locations: [{ path: "src/b.ts", line: 7, column: 2 }],
  truncated: false,
  completeness: "complete",
  sha: SHA,
  path: "src/a.ts",
  kind: "definition",
};
const SESSION = { userId: "u1", expiresAtSec: 1_900_000_000, workspaces: [{ id: "w1", kind: "personal" }] };
const PROVIDER = { provider: "cloud", disclosureVersion: 1, pinned: { sha: SHA, keyDigest: "kd1" } };

type Routes = {
  session?: () => Response;
  provider?: () => Response;
  query?: () => Response | Promise<Response>;
};
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

async function setup(
  opts: { granted?: boolean; on?: boolean; token?: boolean; routes?: Routes; timeoutMs?: number } = {},
) {
  const idb = new IDBFactory();
  const calls: { method: string; url: string; headers: Record<string, string>; signal: boolean }[] = [];
  const routes = opts.routes ?? {};
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ method: init?.method ?? "GET", url, headers, signal: init?.signal instanceof AbortSignal });
    const path = new URL(url).pathname;
    if (path === "/auth/device/session") return (routes.session ?? (() => json(SESSION)))();
    if (path === "/w/w1/repos/42/provider") return (routes.provider ?? (() => json(PROVIDER)))();
    if (path === "/w/w1/repos/42/query") return (routes.query ?? (() => json(OK_BODY)))();
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  const flag = idbOptInStore(idb);
  if (opts.on !== false) await flag.set(true);
  const tokens = idbTokenStore(idb);
  if (opts.token !== false) await tokens.set("cbxs_token");
  const granted = { value: opts.granted !== false };
  const cloud = createCloudDefinition(PATTERN, {
    runtimeId: "id",
    optionsUrl: "chrome-extension://id/options.html",
    permissions: { contains: async () => granted.value },
    idb,
    fetch: fetchFn,
    now: () => 1_800_000_000_000,
    newId: () => "rid-1",
    timeoutMs: opts.timeoutMs ?? 5000,
  }) as CloudDefinition;
  return { cloud, calls, fetchFn, flag, tokens, granted };
}
const paths = (calls: { url: string }[]) => calls.map((c) => new URL(c.url).pathname);

describe("createCloudDefinition", () => {
  it("is not created when no Cloud origin is built in", () => {
    const env = { runtimeId: "id", optionsUrl: "x", permissions: { contains: async () => true } };
    expect(createCloudDefinition(null, env)).toBeNull();
  });

  it("asks the session, the provider and then the query, each with a bearer token, a proof and a timeout", async () => {
    const s = await setup();
    expect(await s.cloud.ready()).toBe(true);
    expect(await s.cloud.find(Q)).toEqual({ path: "src/b.ts", line: 7, column: 2 });
    expect(paths(s.calls)).toEqual(["/auth/device/session", "/w/w1/repos/42/provider", "/w/w1/repos/42/query"]);
    for (const c of s.calls) {
      expect(c.method).toBe("GET");
      expect(c.url.startsWith(`${ORIGIN}/`)).toBe(true);
      expect(c.headers.Authorization).toBe("Bearer cbxs_token");
      expect(c.headers["X-Cbx-Proof"]).toEqual(expect.any(String));
      expect(c.signal).toBe(true);
    }
    const u = new URL(s.calls[2]?.url ?? "");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      v: "1",
      kind: "definition",
      key: "kd1",
      path: "src/a.ts",
      line: "3",
      col: "4",
      rid: "rid-1",
      limit: "10",
    });
    expect([...u.searchParams.keys()]).toHaveLength(8);
  });

  it.each([
    ["the opt-in is off", { on: false }],
    ["the host permission is not granted", { granted: false }],
    ["the user is signed out", { token: false }],
  ])("is not ready and makes no request when %s", async (_n, opts) => {
    const s = await setup(opts);
    expect(await s.cloud.ready()).toBe(false);
    expect(await s.cloud.find(Q)).toBeNull();
    expect(s.fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    [
      "two workspaces",
      {
        ...SESSION,
        workspaces: [
          { id: "w1", kind: "personal" },
          { id: "w2", kind: "team" },
        ],
      },
    ],
    ["no workspace", { ...SESSION, workspaces: [] }],
    ["an extra session key", { ...SESSION, extra: 1 }],
  ])("asks nothing after the session for %s", async (_n, session) => {
    const s = await setup({ routes: { session: () => json(session) } });
    expect(await s.cloud.find(Q)).toBeNull();
    expect(paths(s.calls)).toEqual(["/auth/device/session"]);
  });

  it.each([
    ["the provider is local", { provider: "local", disclosureVersion: 1 }],
    ["there is no pin", { provider: "cloud", disclosureVersion: 1 }],
    [
      "the pin is another commit than the page shows",
      { ...PROVIDER, pinned: { sha: "b".repeat(40), keyDigest: "kd1" } },
    ],
  ])("makes no query when %s", async (_n, provider) => {
    const s = await setup({ routes: { provider: () => json(provider) } });
    expect(await s.cloud.find(Q)).toBeNull();
    expect(paths(s.calls)).toEqual(["/auth/device/session", "/w/w1/repos/42/provider"]);
  });

  it.each([
    ["another commit than the pin", { ...OK_BODY, sha: "b".repeat(40) }],
    ["another path than the request", { ...OK_BODY, path: "src/else.ts" }],
    ["another kind", { ...OK_BODY, kind: "usages" }],
    [
      "an ambiguous state",
      {
        state: "ambiguous",
        candidates: OK_BODY.locations,
        truncated: false,
        sha: SHA,
        path: "src/a.ts",
        kind: "definition",
      },
    ],
    ["a partial completeness", { ...OK_BODY, completeness: "partial" }],
    ["a truncated answer", { ...OK_BODY, truncated: true }],
    ["two locations", { ...OK_BODY, locations: [OK_BODY.locations[0], OK_BODY.locations[0]] }],
  ])("is no answer for a query reply with %s", async (_n, body) => {
    const s = await setup({ routes: { query: () => json(body) } });
    expect(await s.cloud.find(Q)).toBeNull();
    expect(s.calls).toHaveLength(3);
  });

  it.each([400, 404, 429, 500, 503])("a %s on the query is no answer, with no retry", async (status) => {
    const s = await setup({ routes: { query: () => new Response("{}", { status, headers: { "Retry-After": "5" } }) } });
    expect(await s.cloud.find(Q)).toBeNull();
    expect(s.calls).toHaveLength(3);
  });

  it("a 404 on the provider is no answer, with no query", async () => {
    const s = await setup({ routes: { provider: () => new Response("{}", { status: 404 }) } });
    expect(await s.cloud.find(Q)).toBeNull();
    expect(s.calls).toHaveLength(2);
  });

  it("a reply that is not JSON is no answer", async () => {
    const s = await setup({ routes: { query: () => new Response("<html>", { status: 200 }) } });
    expect(await s.cloud.find(Q)).toBeNull();
  });

  it("a network failure is no answer", async () => {
    const s = await setup();
    (s.fetchFn as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("offline"));
    expect(await s.cloud.find(Q)).toBeNull();
  });

  it("drops the answer when Cloud is turned off while the query is in flight", async () => {
    let off: () => Promise<void> = async () => undefined;
    const s = await setup({
      routes: {
        query: async () => {
          await off();
          return json(OK_BODY);
        },
      },
    });
    off = () => s.flag.set(false);
    expect(await s.cloud.find(Q)).toBeNull();
    expect(s.calls).toHaveLength(3);
  });

  it("asks no query when Cloud is turned off while the provider is in flight", async () => {
    let off: () => Promise<void> = async () => undefined;
    const s = await setup({
      routes: { provider: () => json(PROVIDER) },
    });
    off = () => s.flag.set(false);
    (s.fetchFn as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => json(SESSION));
    (s.fetchFn as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await off();
      return json(PROVIDER);
    });
    expect(await s.cloud.find(Q)).toBeNull();
    expect(s.fetchFn).toHaveBeenCalledTimes(2);
  });

  it("drops the answer when the user signs out while the query is in flight", async () => {
    let out: () => Promise<void> = async () => undefined;
    const s = await setup({
      routes: {
        query: async () => {
          await out();
          return json(OK_BODY);
        },
      },
    });
    out = () => s.tokens.clear();
    expect(await s.cloud.find(Q)).toBeNull();
  });

  it("aborts a server that never answers and ends in no answer", async () => {
    const s = await setup({ timeoutMs: 30 });
    (s.fetchFn as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (_u: unknown, init?: RequestInit) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "TimeoutError")));
        }),
    );
    expect(await s.cloud.find(Q)).toBeNull();
    expect(s.fetchFn).toHaveBeenCalledTimes(1);
  });

  it("a 401 drops the token, and the next lookups make no request until sign-in", async () => {
    const s = await setup({ routes: { session: () => new Response("{}", { status: 401 }) } });
    expect(await s.cloud.find(Q)).toBeNull();
    const after401 = s.fetchFn as unknown as { mock: { calls: unknown[] } };
    const made = after401.mock.calls.length;
    expect(made).toBe(2); // the one clock-resync retry, then signed out
    expect(await s.tokens.get()).toBeUndefined();
    expect(await s.cloud.ready()).toBe(false);
    expect(await s.cloud.find(Q)).toBeNull();
    expect(await s.cloud.find(Q)).toBeNull();
    expect(after401.mock.calls).toHaveLength(made);
  });
});
