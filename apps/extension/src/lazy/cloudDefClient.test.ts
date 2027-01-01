import { describe, expect, it, vi } from "vitest";
import { createShardClient } from "./lookup";
import { requestCloudDef } from "./cloudDefClient";

const SHA = "a".repeat(40);
const PATH = "src/a.ts";
const HREF = `https://github.com/o/r/blob/${SHA}/${PATH}`;
const HINT = { sha: SHA, path: PATH };
const cloudReply = (over: Record<string, unknown> = {}) => ({
  ok: true,
  status: "cloud",
  sha: SHA,
  path: PATH,
  target: { path: "src/b.ts", line: 7, column: 2 },
  ...over,
});
const port = (r: unknown) => {
  const sendMessage = vi.fn(async (_m: unknown) => r);
  return { sendMessage };
};

describe("requestCloudDef", () => {
  it("sends exactly {kind, href, observed, line, col} and returns the target with the replied identity", async () => {
    const p = port(cloudReply());
    expect(await requestCloudDef(p, HREF, HINT, 3, 4)).toEqual({
      target: { path: "src/b.ts", line: 7, start: 2 },
      identity: { sha: SHA, path: PATH },
    });
    expect(p.sendMessage.mock.calls).toEqual([[{ kind: "cloudDef", href: HREF, observed: SHA, line: 3, col: 4 }]]);
  });

  it("sends nothing without a page hint, or for a page that is not a blob route", async () => {
    const p = port(cloudReply());
    expect(await requestCloudDef(p, HREF, null, 3, 4)).toBeNull();
    expect(await requestCloudDef(p, "https://github.com/o/r", HINT, 3, 4)).toBeNull();
    expect(p.sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["another commit", cloudReply({ sha: "f".repeat(40) })],
    ["another path", cloudReply({ path: "src/else.ts" })],
    ["an extra key", cloudReply({ extra: 1 })],
    ["an unindexed reply", { ok: true, status: "unindexed" }],
    ["a refusal", { ok: false, reason: "forbidden" }],
    ["garbage", "cloud"],
  ])("%s is no answer", async (_n, reply) => {
    expect(await requestCloudDef(port(reply), HREF, HINT, 3, 4)).toBeNull();
  });

  it("a rejected channel is no answer", async () => {
    const p = { sendMessage: vi.fn(async () => Promise.reject(new Error("closed"))) };
    expect(await requestCloudDef(p, HREF, HINT, 3, 4)).toBeNull();
  });
});

describe("the shard client with a cloud source", () => {
  const unindexed = async () => ({ status: "unindexed" }) as const;
  const hit = { target: { path: "src/b.ts", line: 7, start: 2 }, identity: { sha: SHA, path: PATH } };
  const ask = (c: { lookup: (r: never) => Promise<unknown> }) =>
    c.lookup({ href: HREF, line: 3, start: 4, end: 7 } as never);

  it("asks cloud once per click, only for an unindexed route, and marks the answer `cloud`", async () => {
    const cloud = vi.fn(async () => hit);
    const c = createShardClient(unindexed, () => HINT, cloud);
    expect(await ask(c)).toEqual({ ok: true, target: hit.target, identity: hit.identity, cloud: true });
    await ask(c);
    expect(cloud).toHaveBeenCalledTimes(2);
    expect(cloud).toHaveBeenCalledWith(HREF, HINT, 3, 4);
  });

  it("a cloud miss stays `unindexed`, never `no-symbol`", async () => {
    const c = createShardClient(
      unindexed,
      () => HINT,
      async () => null,
    );
    expect(await ask(c)).toEqual({ ok: true, status: "unindexed" });
  });

  it("a cloud source that throws stays `unindexed`", async () => {
    const c = createShardClient(
      unindexed,
      () => HINT,
      async () => Promise.reject(new Error("x")),
    );
    expect(await ask(c)).toEqual({ ok: true, status: "unindexed" });
  });

  it.each(["stale", "unavailable", "incomplete"] as const)(
    "is never asked when the local answer is %s",
    async (status) => {
      const cloud = vi.fn(async () => hit);
      const src = async () => (status === "incomplete" ? { status, identity: HINT } : { status });
      const c = createShardClient(src as never, () => HINT, cloud);
      await ask(c);
      expect(cloud).not.toHaveBeenCalled();
    },
  );

  it("is not asked when the page has no hint", async () => {
    const cloud = vi.fn(async () => hit);
    const c = createShardClient(unindexed, () => null, cloud);
    expect(await ask(c)).toEqual({ ok: true, status: "unindexed" });
    expect(cloud).not.toHaveBeenCalled();
  });

  it("without a cloud source (the default build) an unindexed route is `unindexed` and nothing else is produced", async () => {
    const c = createShardClient(unindexed, () => HINT);
    expect(await ask(c)).toEqual({ ok: true, status: "unindexed" });
  });

  it("drops an answer that arrives after the route changed", async () => {
    let release: (h: typeof hit) => void = () => undefined;
    const slow = new Promise<typeof hit>((r) => {
      release = r;
    });
    const c = createShardClient(
      unindexed,
      () => HINT,
      () => slow,
    );
    const pending = ask(c);
    await Promise.resolve();
    c.drop();
    release(hit);
    expect(await pending).toEqual({ ok: false, reason: "unavailable" });
  });
});
