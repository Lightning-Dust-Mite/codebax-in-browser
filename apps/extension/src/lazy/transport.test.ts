import { describe, expect, it, vi } from "vitest";
import { indexedReply, REPLY_SHA, sampleShard } from "../../tests/shard-fixtures";
import { encodeShard } from "../defShard";
import { type RuntimePort, requestShard } from "./transport";

const HREF = "https://github.com/o/r/blob/main/a.py#L3";
const SHA = "0123456789abcdef0123456789abcdef01234567";

function port(reply: () => unknown): RuntimePort & { sendMessage: ReturnType<typeof vi.fn> } {
  return { sendMessage: vi.fn(() => Promise.resolve(reply())) };
}

describe("requestShard", () => {
  it("sends exactly one {kind, href} message and returns the validated shard", async () => {
    const p = port(() => indexedReply(encodeShard(sampleShard())));
    const r = await requestShard(p, HREF);
    expect(p.sendMessage).toHaveBeenCalledTimes(1);
    expect(p.sendMessage).toHaveBeenCalledWith({ kind: "shard", href: HREF });
    expect(r.status).toBe("indexed");
    if (r.status === "indexed") expect(r.shard.paths).toEqual(["a.py", "b.py"]);
  });

  it("passes unindexed through", async () => {
    expect(
      await requestShard(
        port(() => ({ ok: true, status: "unindexed" })),
        HREF,
      ),
    ).toEqual({ status: "unindexed" });
  });

  it.each([
    "bad-href",
    "forbidden",
    "identity-unverifiable",
    "stale",
    "unsupported-language",
    "too-large",
    "rate-limited",
    "too-many-requests",
    "unavailable",
  ])("a refusal (%s) is unavailable", async (reason) => {
    expect(
      await requestShard(
        port(() => ({ ok: false, reason })),
        HREF,
      ),
    ).toEqual({ status: "unavailable" });
  });

  it("negative control: malformed replies are unavailable, never trusted", async () => {
    const bytes = encodeShard(sampleShard());
    const good = indexedReply(bytes);
    const hostile = JSON.parse('{"ok":true,"status":"unindexed","__proto__":{"ok":true}}');
    const hostileIndexed = JSON.parse(JSON.stringify(good).replace("{", '{"__proto__":{"x":1},'));
    for (const reply of [
      undefined,
      null,
      "indexed",
      42,
      [],
      {},
      { ok: true },
      { ok: true, status: "other" },
      { ok: "true", status: "unindexed" },
      { ok: true, status: "unindexed", extra: 1 },
      { ok: false },
      { ok: false, reason: "free text" },
      { ok: false, reason: "unavailable", extra: 1 },
      { ...good, extra: 1 },
      { ok: true, status: "indexed", path: good.path, size: good.size, data: good.data }, // no sha
      { ...good, sha: REPLY_SHA.toUpperCase() },
      { ...good, sha: REPLY_SHA.slice(1) },
      { ...good, sha: 7 },
      { ...good, size: -1 },
      { ...good, size: 1.5 },
      { ...good, size: 3 * 1024 * 1024 },
      { ...good, path: "" },
      { ...good, path: 7 },
      { ...good, data: 7 },
      hostile,
      hostileIndexed,
    ])
      expect(
        await requestShard(
          port(() => reply),
          HREF,
        ),
      ).toEqual({ status: "unavailable" });
  });

  it("negative control: size mismatch and bad base64 are unavailable", async () => {
    const bytes = encodeShard(sampleShard());
    for (const reply of [
      indexedReply(bytes, "a.py", bytes.length + 1),
      indexedReply(bytes, "a.py", bytes.length - 1),
      { ...indexedReply(bytes), data: "!!!not base64!!!" },
    ])
      expect(
        await requestShard(
          port(() => reply),
          HREF,
        ),
      ).toEqual({ status: "unavailable" });
  });

  it("negative control: a reply for another file than the page's is unavailable", async () => {
    // reply names other.py (a valid shard for it) while the page is a.py
    const other = encodeShard(sampleShard("other.py"));
    expect(
      await requestShard(
        port(() => indexedReply(other, "other.py")),
        HREF,
      ),
    ).toEqual({ status: "unavailable" });
    // path matches the page, but the bytes are the shard of another file
    expect(
      await requestShard(
        port(() => indexedReply(other, "a.py")),
        HREF,
      ),
    ).toEqual({ status: "unavailable" });
    // a reply path that is only a text suffix of the page path (not a whole segment) does not match
    expect(
      await requestShard(
        port(() => indexedReply(encodeShard(sampleShard("xa.py")), "xa.py")),
        HREF,
      ),
    ).toEqual({
      status: "unavailable",
    });
  });

  it("matches a branch route by path suffix and a SHA route by its stated path", async () => {
    const nested = "https://github.com/o/r/blob/feature/x/src/a.py";
    const bytes = encodeShard(sampleShard("src/a.py"));
    expect(
      (
        await requestShard(
          port(() => indexedReply(bytes, "src/a.py")),
          nested,
        )
      ).status,
    ).toBe("indexed");
    const bySha = `https://github.com/o/r/blob/${SHA}/src/a.py`;
    expect(
      (
        await requestShard(
          port(() => indexedReply(bytes, "src/a.py")),
          bySha,
        )
      ).status,
    ).toBe("indexed");
    const wrong = encodeShard(sampleShard("a.py"));
    expect(
      await requestShard(
        port(() => indexedReply(wrong, "a.py")),
        bySha,
      ),
    ).toEqual({ status: "unavailable" });
  });

  it("negative control: undecodable shard bytes are unavailable", async () => {
    const bytes = encodeShard(sampleShard());
    const corrupt = bytes.slice();
    corrupt[0] = 0;
    for (const b of [corrupt, bytes.slice(0, bytes.length - 1), new Uint8Array(bytes.length)])
      expect(
        await requestShard(
          port(() => indexedReply(b)),
          HREF,
        ),
      ).toEqual({ status: "unavailable" });
  });

  it("a rejecting, throwing or missing channel is unavailable and is not retried", async () => {
    const rejecting: RuntimePort = { sendMessage: vi.fn(() => Promise.reject(new Error("port closed"))) };
    expect(await requestShard(rejecting, HREF)).toEqual({ status: "unavailable" });
    expect(rejecting.sendMessage).toHaveBeenCalledTimes(1);
    const throwing: RuntimePort = {
      sendMessage: () => {
        throw new Error("Extension context invalidated.");
      },
    };
    expect(await requestShard(throwing, HREF)).toEqual({ status: "unavailable" });
  });

  it("sends nothing for a page that is not a blob route", async () => {
    const p = port(() => ({ ok: true, status: "unindexed" }));
    expect(await requestShard(p, "https://github.com/o/r")).toEqual({ status: "unavailable" });
    expect(await requestShard(p, "https://evil.example/o/r/blob/main/a.py")).toEqual({ status: "unavailable" });
    expect(p.sendMessage).not.toHaveBeenCalled();
  });
});
