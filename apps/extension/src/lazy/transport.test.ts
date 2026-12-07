import { describe, expect, it, vi } from "vitest";
import { indexedReply, REPLY_SHA, sampleShard } from "../../tests/shard-fixtures";
import { encodeShard } from "../defShard";
import type { PageHint } from "./pageHint";
import { type RuntimePort, requestShard } from "./transport";

const HREF = "https://github.com/o/r/blob/main/a.py#L3";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const HINT: PageHint = { sha: REPLY_SHA, path: "a.py" };

const ask = (p: RuntimePort, href: string, hint: PageHint | null = HINT) => requestShard(p, href, hint);

function port(reply: () => unknown): RuntimePort & { sendMessage: ReturnType<typeof vi.fn> } {
  return { sendMessage: vi.fn(() => Promise.resolve(reply())) };
}

describe("requestShard", () => {
  it("sends exactly one {kind, href, observed} message and returns the validated shard", async () => {
    const p = port(() => indexedReply(encodeShard(sampleShard())));
    const r = await ask(p, HREF);
    expect(p.sendMessage).toHaveBeenCalledTimes(1);
    expect(p.sendMessage).toHaveBeenCalledWith({ kind: "shard", href: HREF, observed: REPLY_SHA });
    expect(r.status).toBe("indexed");
    if (r.status === "indexed") expect(r.shard.paths).toEqual(["a.py", "b.py"]);
  });

  it("an indexed result carries exactly the replied {sha, path}, frozen, and nothing else", async () => {
    const r = await ask(
      port(() => indexedReply(encodeShard(sampleShard()))),
      HREF,
    );
    if (r.status !== "indexed") throw new Error("expected indexed");
    expect(r.identity).toEqual({ sha: REPLY_SHA, path: "a.py" });
    expect(Object.keys(r.identity)).toEqual(["sha", "path"]);
    expect(Object.isFrozen(r.identity)).toBe(true);
  });

  it("a reply for another commit or another path has no identity because it is never accepted", async () => {
    const bytes = encodeShard(sampleShard());
    for (const reply of [indexedReply(bytes, "a.py", undefined, "f".repeat(40)), indexedReply(bytes, "b.py")])
      expect(
        await ask(
          port(() => reply),
          HREF,
        ),
      ).toEqual({ status: "unavailable" });
  });

  describe("an incomplete reply (partial index)", () => {
    const incomplete = (sha = REPLY_SHA, path = "a.py") => ({ ok: true, status: "incomplete", sha, path });

    it("is accepted only for the displayed commit and file, and carries the frozen replied {sha, path}", async () => {
      const r = await ask(
        port(() => incomplete()),
        HREF,
      );
      expect(r).toEqual({ status: "incomplete", identity: { sha: REPLY_SHA, path: "a.py" } });
      if (r.status !== "incomplete") throw new Error("expected incomplete");
      expect(Object.keys(r.identity)).toEqual(["sha", "path"]);
      expect(Object.isFrozen(r.identity)).toBe(true);
    });

    it.each([
      ["another commit", incomplete("f".repeat(40))],
      ["another path", incomplete(REPLY_SHA, "b.py")],
      ["a path that only ends the same", incomplete(REPLY_SHA, "x/a.py")],
      ["an extra key", { ...incomplete(), data: "AAAA" }],
      ["an extra size key", { ...incomplete(), size: 0 }],
      ["a missing path", { ok: true, status: "incomplete", sha: REPLY_SHA }],
      ["a malformed sha", incomplete("not-a-sha")],
    ])("%s is unavailable, never incomplete", async (_n, reply) => {
      expect(
        await ask(
          port(() => reply),
          HREF,
        ),
      ).toEqual({ status: "unavailable" });
    });
  });

  it("passes unindexed through", async () => {
    expect(
      await ask(
        port(() => ({ ok: true, status: "unindexed" })),
        HREF,
      ),
    ).toEqual({ status: "unindexed" });
  });

  it.each([
    "bad-href",
    "forbidden",
    "identity-unverifiable",
    "unsupported-language",
    "too-large",
    "rate-limited",
    "too-many-requests",
    "unavailable",
  ])("a refusal (%s) is unavailable", async (reason) => {
    expect(
      await ask(
        port(() => ({ ok: false, reason })),
        HREF,
      ),
    ).toEqual({ status: "unavailable" });
  });

  it("a stale refusal is its own result, never unavailable and never an answer", async () => {
    const p = port(() => ({ ok: false, reason: "stale" }));
    expect(await ask(p, HREF)).toEqual({ status: "stale" });
    expect(p.sendMessage).toHaveBeenCalledTimes(1);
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
        await ask(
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
        await ask(
          port(() => reply),
          HREF,
        ),
      ).toEqual({ status: "unavailable" });
  });

  it("negative control: a reply for another file than the page's is unavailable", async () => {
    // reply names other.py (a valid shard for it) while the page is a.py
    const other = encodeShard(sampleShard("other.py"));
    expect(
      await ask(
        port(() => indexedReply(other, "other.py")),
        HREF,
      ),
    ).toEqual({ status: "unavailable" });
    // path matches the page, but the bytes are the shard of another file
    expect(
      await ask(
        port(() => indexedReply(other, "a.py")),
        HREF,
      ),
    ).toEqual({ status: "unavailable" });
    // a reply path that is only a text suffix of the page path (not a whole segment) does not match
    expect(
      await ask(
        port(() => indexedReply(encodeShard(sampleShard("xa.py")), "xa.py")),
        HREF,
      ),
    ).toEqual({
      status: "unavailable",
    });
  });

  it("accepts a reply whose path is exactly the path the page displays, on a branch route and a SHA route", async () => {
    const nested = "https://github.com/o/r/blob/feature/x/src/a.py";
    const bytes = encodeShard(sampleShard("src/a.py"));
    const hint: PageHint = { sha: REPLY_SHA, path: "src/a.py" };
    expect(
      (
        await ask(
          port(() => indexedReply(bytes, "src/a.py")),
          nested,
          hint,
        )
      ).status,
    ).toBe("indexed");
    const bySha = `https://github.com/o/r/blob/${SHA}/src/a.py`;
    expect(
      (
        await ask(
          port(() => indexedReply(bytes, "src/a.py")),
          bySha,
          { sha: SHA, path: "src/a.py" },
        )
      ).status,
    ).toBe("indexed");
  });

  it("negative control: undecodable shard bytes are unavailable", async () => {
    const bytes = encodeShard(sampleShard());
    const corrupt = bytes.slice();
    corrupt[0] = 0;
    for (const b of [corrupt, bytes.slice(0, bytes.length - 1), new Uint8Array(bytes.length)])
      expect(
        await ask(
          port(() => indexedReply(b)),
          HREF,
        ),
      ).toEqual({ status: "unavailable" });
  });

  it("a rejecting, throwing or missing channel is unavailable and is not retried", async () => {
    const rejecting: RuntimePort = { sendMessage: vi.fn(() => Promise.reject(new Error("port closed"))) };
    expect(await ask(rejecting, HREF)).toEqual({ status: "unavailable" });
    expect(rejecting.sendMessage).toHaveBeenCalledTimes(1);
    const throwing: RuntimePort = {
      sendMessage: () => {
        throw new Error("Extension context invalidated.");
      },
    };
    expect(await ask(throwing, HREF)).toEqual({ status: "unavailable" });
  });

  it("sends nothing for a page that is not a blob route", async () => {
    const p = port(() => ({ ok: true, status: "unindexed" }));
    expect(await ask(p, "https://github.com/o/r")).toEqual({ status: "unavailable" });
    expect(await ask(p, "https://evil.example/o/r/blob/main/a.py")).toEqual({ status: "unavailable" });
    expect(p.sendMessage).not.toHaveBeenCalled();
  });

  it("sends observed with the hint's commit; without a hint NOTHING is sent (zero sendMessage) and the answer is unavailable", async () => {
    const bytes = encodeShard(sampleShard());
    const withHint = port(() => indexedReply(bytes));
    await ask(withHint, HREF);
    expect(withHint.sendMessage).toHaveBeenCalledWith({ kind: "shard", href: HREF, observed: HINT.sha });
    for (const reply of [indexedReply(bytes), { ok: true, status: "unindexed" }, { ok: false, reason: "stale" }]) {
      const p = port(() => reply);
      expect(await ask(p, HREF, null)).toEqual({ status: "unavailable" });
      expect(p.sendMessage).not.toHaveBeenCalled();
    }
  });

  it("a reply for another commit than the page displays is unavailable (forged or stale hint, wrong sha)", async () => {
    const bytes = encodeShard(sampleShard());
    const other = "f".repeat(40);
    // the worker answered for another commit than the hint
    expect(
      await ask(
        port(() => indexedReply(bytes, "a.py", bytes.length, other)),
        HREF,
      ),
    ).toEqual({
      status: "unavailable",
    });
    // a hint equal to a stale cached commit gets no answer for the tip either
    expect(
      await ask(
        port(() => indexedReply(bytes)),
        HREF,
        { sha: other, path: "a.py" },
      ),
    ).toEqual({ status: "unavailable" });
  });

  it("a branch reply path must equal the displayed path exactly, not be a suffix of it (same-tip rename)", async () => {
    // page: branch `feature` + path `x/src/a.py`; the branch was renamed to `feature/x`, so the worker splits it as `src/a.py`
    const href = "https://github.com/o/r/blob/feature/x/src/a.py";
    const bytes = encodeShard(sampleShard("src/a.py"));
    expect(
      await ask(
        port(() => indexedReply(bytes, "src/a.py")),
        href,
        { sha: REPLY_SHA, path: "x/src/a.py" },
      ),
    ).toEqual({ status: "unavailable" });
    // and the other way: a reply path longer than the displayed one
    const longer = encodeShard(sampleShard("x/src/a.py"));
    expect(
      await ask(
        port(() => indexedReply(longer, "x/src/a.py")),
        href,
        { sha: REPLY_SHA, path: "src/a.py" },
      ),
    ).toEqual({ status: "unavailable" });
  });
});
