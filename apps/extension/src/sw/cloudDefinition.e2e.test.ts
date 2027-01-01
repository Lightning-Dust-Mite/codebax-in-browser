// @vitest-environment node
import "fake-indexeddb/auto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { idbOptInStore } from "../cloud/cloudOptIn";
import { parseCloudDefReply } from "../cloudDefMessages";
import { requestCloudDef } from "../lazy/cloudDefClient";
import { createShardClient } from "../lazy/lookup";
import type { ApiResult, GithubApi } from "../refResolver";
import { openShardStore } from "../store/shardStore";
import { createCallBudget } from "./callBudget";
import { handleCloudDef } from "./cloudDefQuery";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { createCloudDefinition, createCloudRoute } from "./swCloudRoute";
import { createTipCoalescer } from "./tipReads";

// LOCAL end to end, no browser and no real Cloud: a loopback HTTP server (Node http on 127.0.0.1) that plays the Cloud API, the real fetch and the
// real WebCrypto proof, the real sign-in route, the real worker handler and the real content-side client. The fake server checks only that a bearer
// token and a proof header are present; it does NOT verify the proof signature (NOT_VERIFIED against the real server).
const SHA = "a".repeat(40);
const ID = "ext-id";
const OPTIONS = `chrome-extension://${ID}/options.html`;
const PAGE = `https://github.com/o/r/blob/${SHA}/src/x.ts`;
const HINT = { sha: SHA, path: "src/x.ts" };
const TOKEN = "cbxs_e2e_token";

let server: http.Server;
let base = "";
const seen: string[] = [];
let revoked = false;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    seen.push(`${req.method} ${url.pathname}`);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    req.resume(); // the request bodies are not inspected
    req.on("end", () => {
      const authed = req.headers.authorization === `Bearer ${TOKEN}` && typeof req.headers["x-cbx-proof"] === "string";
      if (url.pathname === "/auth/device/start")
        return send(200, {
          userCode: "ABCD2345",
          deviceCode: "device-code-e2e",
          verifyUrl: "/auth/device",
          serverTimeSec: 1_800_000_000,
          expiresInSec: 300,
          intervalSec: 5,
        });
      if (url.pathname === "/auth/device/token") return send(200, { status: "approved", sessionToken: TOKEN });
      if (!authed || revoked) return send(401, { error: "unauthorized" });
      if (url.pathname === "/auth/device/revoke") {
        revoked = true;
        return send(200, {});
      }
      if (url.pathname === "/auth/device/session")
        return send(200, { userId: "u1", expiresAtSec: 1_900_000_000, workspaces: [{ id: "w1", kind: "personal" }] });
      if (url.pathname === "/w/w1/repos/42/provider")
        return send(200, { provider: "cloud", disclosureVersion: 1, pinned: { sha: SHA, keyDigest: "kd1" } });
      if (url.pathname === "/w/w1/repos/42/query" && url.searchParams.get("path") === "src/x.ts")
        return send(200, {
          state: "ok",
          locations: [{ path: "src/y.ts", line: 7, column: 2 }],
          truncated: false,
          completeness: "complete",
          sha: SHA,
          path: "src/x.ts",
          kind: "definition",
        });
      return send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

function githubApi(): GithubApi {
  const ok = <T>(value: T) => ({ ok: true as const, value }) as ApiResult<T>;
  return {
    repoId: async () => ok(42),
    isCommit: async () => ok(true),
    matchingHeads: async () => ok({ heads: [], complete: true }),
    matchingTags: async () => ok({ heads: [], complete: true }),
    pin: () => undefined,
  } as unknown as GithubApi;
}

describe("sign in, a Cloud-answered lookup, sign out, and then no request", () => {
  it("walks the whole journey", async () => {
    let clock = 1_800_000_000_000;
    const env = {
      runtimeId: ID,
      optionsUrl: OPTIONS,
      permissions: { contains: async () => true },
      now: () => clock,
    };
    const pattern = `${base}/*`;
    const route = createCloudRoute(pattern, env);
    const cloud = createCloudDefinition(pattern, env);
    if (route === null || cloud === null) throw new Error("no route");
    const optionsPage = { id: ID, url: OPTIONS, frameId: 0 };
    const deps = {
      cloud,
      createApi: githubApi,
      openStore: () => openShardStore(),
      runtimeId: ID,
      bound: createRouteBound(),
      refMemo: createRefMemo(),
      tips: createTipCoalescer(),
      budget: createCallBudget({ maxCallsPerTab: 1000, maxCallsPerWindow: 1000, maxCallsPerHour: 1000, now: () => 0 }),
    };
    const port = {
      sendMessage: async (m: unknown) =>
        handleCloudDef(deps as never, m, { id: ID, url: PAGE, frameId: 0, tab: { id: 1 } }),
    };
    const unindexed = async () => ({ status: "unindexed" }) as const;
    const client = createShardClient(
      unindexed,
      () => HINT,
      (href, hint, line, start) => requestCloudDef(port, href, hint, line, start),
    );
    const click = () => client.lookup({ href: PAGE, line: 3, start: 4, end: 7 });

    // Cloud is off: the local answer stands and nothing is asked anywhere.
    expect(await click()).toEqual({ ok: true, status: "unindexed" });
    expect(seen).toEqual([]);

    await idbOptInStore(indexedDB).set(true);
    // The route's reply parser accepts only an https approval address, and this loopback server is http: the first reply is therefore `error`,
    // but the pending request is already stored, so the check below polls it exactly as after a normal start.
    expect(await route({ kind: "cloudSignIn", v: 1 }, optionsPage)).toMatchObject({ state: "error" });
    expect(seen).toEqual(["POST /auth/device/start"]);
    clock += 10_000;
    expect(await route({ kind: "cloudCheck", v: 1 }, optionsPage)).toMatchObject({ state: "signed-in" });
    seen.length = 0;

    expect(await click()).toEqual({
      ok: true,
      target: { path: "src/y.ts", line: 7, start: 2 },
      identity: { sha: SHA, path: "src/x.ts" },
      cloud: true,
    });
    expect(seen).toEqual(["GET /auth/device/session", "GET /w/w1/repos/42/provider", "GET /w/w1/repos/42/query"]);
    expect(
      parseCloudDefReply(await port.sendMessage({ kind: "cloudDef", href: PAGE, observed: SHA, line: 3, col: 4 })),
    ).toMatchObject({
      status: "cloud",
    });

    expect(await route({ kind: "cloudSignOut", v: 1 }, optionsPage)).toMatchObject({ state: "signed-out" });
    expect(seen.at(-1)).toBe("POST /auth/device/revoke");
    seen.length = 0;
    expect(await click()).toEqual({ ok: true, status: "unindexed" });
    expect(await click()).toEqual({ ok: true, status: "unindexed" });
    expect(seen).toEqual([]);
  });
});
