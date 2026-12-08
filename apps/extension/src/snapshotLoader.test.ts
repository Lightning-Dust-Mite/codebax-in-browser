import { describe, expect, it, vi } from "vitest";
import { entry, gzip, repoTarball, tarball } from "../tests/support/tarWriter";
import { makeSnapshotIdentity, type SnapshotIdentity } from "./snapshot/identity";
import { type LoadProgress, loadSnapshot } from "./snapshotLoader";

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const ROOT = `r-${SHA}`;
const id = makeSnapshotIdentity({ repoId: 9, owner: "o", repo: "r", sha: SHA }) as SnapshotIdentity;
const dec = new TextDecoder();

function reply(body: Uint8Array | null, status = 200): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const res = new Response(body === null ? null : (body as BlobPart), { status });
    Object.defineProperty(res, "url", { value: String(input) });
    return res;
  }) as typeof fetch;
}
const load = (gz: Uint8Array, extra: Parameters<typeof loadSnapshot>[1] = {}) =>
  loadSnapshot(id, { fetch: { fetchFn: reply(gz) }, ...extra });

describe("loadSnapshot (production path = verified extraction)", () => {
  it("accepts a good tarball and returns the indexer-ready map with coverage", async () => {
    const out = await load(repoTarball(ROOT, { "src/a.py": "x = 1\n", "tsconfig.json": "{}", "README.md": "hi" }));
    if (!out.ok) throw new Error(out.reason);
    expect([...out.files.keys()]).toEqual(["src/a.py", "tsconfig.json"]);
    expect(dec.decode(out.files.get("src/a.py"))).toBe("x = 1\n");
    expect(out.coverage).toMatchObject({ complete: true, keptFiles: 2, ignoredByReason: { "not-allowlisted": 1 } });
  });

  it("REJECTS a tarball whose wrapper SHA differs from the requested commit (wrong-commit), with no files", async () => {
    const out = await load(repoTarball(`r-${OTHER}`, { "src/a.py": "x = 1\n" }));
    expect(out).toEqual({ ok: false, reason: "wrong-commit" });
  });

  it("rejects a wrapper without any SHA and a second wrapper", async () => {
    expect(await load(repoTarball("r-main", { "a.py": "1" }))).toEqual({ ok: false, reason: "wrong-commit" });
    const two = gzip(
      tarball([entry({ name: `${ROOT}/a.py`, body: "1" }), entry({ name: `r2-${SHA}/b.py`, body: "2" })]),
    );
    expect(await load(two)).toEqual({ ok: false, reason: "wrong-commit" });
  });

  it("refuses path traversal, absolute paths and tails through the same extractor", async () => {
    const trav = gzip(tarball([entry({ name: `${ROOT}/../../etc/x.py`, body: "1" })]));
    expect(await load(trav)).toEqual({ ok: false, reason: "path-traversal" });
    const abs = gzip(tarball([entry({ name: "/etc/x.py", body: "1" })]));
    expect(await load(abs)).toEqual({ ok: false, reason: "absolute-path" });
    const tail = repoTarball(ROOT, { "a.py": "1" });
    const bad = new Uint8Array([...tail, 1, 2, 3]);
    expect(await load(bad)).toEqual({ ok: false, reason: "corrupt-archive" });
  });

  it("lists a symlink as skipped, never keeps it, and reports a partial read for a source-named link", async () => {
    const gz = gzip(
      tarball([
        entry({ name: `${ROOT}/`, type: "5" }),
        entry({ name: `${ROOT}/evil.py`, type: "2", linkname: "/etc/passwd" }),
        entry({ name: `${ROOT}/ok.py`, body: "1" }),
      ]),
    );
    const out = await load(gz);
    if (!out.ok) throw new Error(out.reason);
    expect([...out.files.keys()]).toEqual(["ok.py"]);
    expect(out.coverage.complete).toBe(false);
    expect(out.coverage.skipped).toEqual([{ path: "evil.py", reason: "symlink" }]);
  });

  it("reports a cap as an incomplete read, not a smaller repository", async () => {
    const out = await load(repoTarball(ROOT, { "a.py": "1", "big.py": "x".repeat(5000) }), {
      limits: { maxFileBytes: 100 },
    });
    if (!out.ok) throw new Error(out.reason);
    expect(out.coverage.complete).toBe(false);
    expect(out.coverage.droppedByReason).toEqual({ "file-too-large": 1 });
  });

  it("refuses a truncated archive instead of presenting it", async () => {
    const gz = repoTarball(ROOT, { "a.py": "x".repeat(4000) });
    expect(await load(gz.subarray(0, gz.length - 12))).toEqual({ ok: false, reason: "corrupt-archive" });
  });

  it("refuses a gzip bomb", async () => {
    const blob = entry({ name: `${ROOT}/blob.bin`, body: new Uint8Array(40 * 1024 * 1024) });
    const out = await load(gzip(tarball([entry({ name: `${ROOT}/`, type: "5" }), blob])));
    expect(out).toEqual({ ok: false, reason: "gzip-bomb" });
  }, 30_000);

  it("maps fetch failures to typed reasons and carries retry and status details", async () => {
    const reasons = (body: Uint8Array | null, status: number) =>
      loadSnapshot(id, { fetch: { fetchFn: reply(body, status) } });
    expect(await reasons(null, 404)).toEqual({ ok: false, reason: "not-found" });
    expect(await reasons(null, 500)).toEqual({ ok: false, reason: "http-error", status: 500 });
    expect(await reasons(null, 429)).toMatchObject({ ok: false, reason: "rate-limited" });
    expect(await loadSnapshot({ ...id, sha: "nope" })).toEqual({ ok: false, reason: "invalid-target" });
  });

  const limited = (status: number, headers: Record<string, string>): typeof fetch =>
    (async (input: Parameters<typeof fetch>[0]) => {
      const res = new Response(null, { status, headers });
      Object.defineProperty(res, "url", { value: String(input) });
      return res;
    }) as typeof fetch;
  const now = () => 1_000_000;

  it("carries the Retry-After wait of a 429 and no files", async () => {
    expect(await loadSnapshot(id, { fetch: { fetchFn: limited(429, { "retry-after": "30" }), now } })).toStrictEqual({
      ok: false,
      reason: "rate-limited",
      retryAfterMs: 30_000,
    });
  });

  it("carries the reset wait of a 403 with remaining=0", async () => {
    expect(
      await loadSnapshot(id, {
        fetch: { fetchFn: limited(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1060" }), now },
      }),
    ).toStrictEqual({ ok: false, reason: "rate-limited", retryAfterMs: 60_000 });
  });

  it("carries no wait when a 429 gives no hint", async () => {
    expect(await loadSnapshot(id, { fetch: { fetchFn: limited(429, {}) } })).toStrictEqual({
      ok: false,
      reason: "rate-limited",
    });
  });

  it("reports an aborted fetch and an abort before extraction as aborted (cancellation works)", async () => {
    const controller = new AbortController();
    controller.abort();
    const failing = (async () => {
      throw new DOMException("aborted", "AbortError");
    }) as unknown as typeof fetch;
    expect(await loadSnapshot(id, { fetch: { fetchFn: failing }, signal: controller.signal })).toEqual({
      ok: false,
      reason: "aborted",
    });
    const c2 = new AbortController();
    const inner = reply(repoTarball(ROOT, { "a.py": "1" }));
    const fetchFn = (async (...args: Parameters<typeof fetch>) => {
      const res = await inner(...args);
      c2.abort(); // the response arrives, then the caller cancels before the archive is read
      return res;
    }) as typeof fetch;
    expect(await loadSnapshot(id, { fetch: { fetchFn }, signal: c2.signal })).toEqual({ ok: false, reason: "aborted" });
  });

  it("reports an oversize download as too-large (declared, and streamed past the cap)", async () => {
    const gz = repoTarball(ROOT, { "a.py": "x".repeat(4000) });
    expect(await loadSnapshot(id, { fetch: { fetchFn: reply(gz), maxCompressedBytes: 50 } })).toEqual({
      ok: false,
      reason: "too-large",
    });
  });

  it("maps an off-list final URL and a non-abort fetch failure", async () => {
    const off = (async () => {
      const res = new Response(new Blob([new Uint8Array(4)]), { status: 200 });
      Object.defineProperty(res, "url", { value: "https://evil.example/x" });
      return res;
    }) as typeof fetch;
    expect(await loadSnapshot(id, { fetch: { fetchFn: off } })).toEqual({ ok: false, reason: "off-allowlist" });
    const down = (async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    expect(await loadSnapshot(id, { fetch: { fetchFn: down } })).toEqual({ ok: false, reason: "network-error" });
  });

  describe("download phase", () => {
    const stalled = (headers: Record<string, string> = {}): typeof fetch =>
      (async (input: Parameters<typeof fetch>[0]) => {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new Uint8Array([0x1f, 0x8b])); // a gzip header, then silence
          },
        });
        const res = new Response(body, { status: 200, headers });
        Object.defineProperty(res, "url", { value: String(input) });
        return res;
      }) as typeof fetch;

    it("maps a stalled body to timeout (the download has its own clock)", async () => {
      // The elapsed-time bound was a proxy for "the download's own clock is the caller's maxMillis, and its expiry maps to timeout".
      // Capture the timer the loader arms (its duration is the property) and fire it by hand once the body is stalled.
      const fire = new AbortController();
      const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValue(fire.signal);
      try {
        const pending = loadSnapshot(id, { fetch: { fetchFn: stalled() }, limits: { maxMillis: 80 } });
        await new Promise((r) => setImmediate(r)); // let the loader reach the stalled body
        fire.abort(new DOMException("timed out", "TimeoutError"));
        expect(await pending).toEqual({ ok: false, reason: "timeout" });
        expect(timer).toHaveBeenCalledWith(80);
      } finally {
        timer.mockRestore();
      }
    });

    it("maps a fetch that never answers to timeout, and tells a caller abort apart from the timer", async () => {
      const hang = ((_url: unknown, init?: RequestInit) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
        })) as unknown as typeof fetch;
      expect(await loadSnapshot(id, { fetch: { fetchFn: hang }, limits: { maxMillis: 50 } })).toEqual({
        ok: false,
        reason: "timeout",
      });
      const c = new AbortController();
      setTimeout(() => c.abort(), 20);
      expect(
        await loadSnapshot(id, { fetch: { fetchFn: hang }, limits: { maxMillis: 5000 }, signal: c.signal }),
      ).toEqual({
        ok: false,
        reason: "aborted",
      });
    });

    it("falls back to the default clock for a non-finite or non-positive maxMillis instead of throwing", async () => {
      for (const maxMillis of [Number.NaN, 0, -5, Number.POSITIVE_INFINITY]) {
        const out = await loadSnapshot(id, {
          fetch: { fetchFn: reply(repoTarball(ROOT, { "a.py": "1" })) },
          limits: { maxMillis },
        });
        expect(out.ok, String(maxMillis)).toBe(true);
      }
    });

    it("a caller abort during a stalled body is aborted, not timeout", async () => {
      const c = new AbortController();
      setTimeout(() => c.abort(), 20);
      expect(await loadSnapshot(id, { fetch: { fetchFn: stalled() }, signal: c.signal })).toEqual({
        ok: false,
        reason: "aborted",
      });
    });

    it("reads a body whose Content-Length is exact, too small (fallback) or too large (fallback)", async () => {
      const gz = repoTarball(ROOT, { "a.py": "1" });
      for (const declared of [gz.length, gz.length - 10, gz.length + 10]) {
        const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
          const res = new Response(gz as BlobPart, { status: 200, headers: { "content-length": String(declared) } });
          Object.defineProperty(res, "url", { value: String(input) });
          return res;
        }) as typeof fetch;
        const out = await loadSnapshot(id, { fetch: { fetchFn } });
        expect(out.ok, `declared ${declared}`).toBe(true);
      }
    });

    it("refuses a declared body over the 64 MB default as too-large without reading it", async () => {
      const big = (async (input: Parameters<typeof fetch>[0]) => {
        const res = new Response(new Blob([new Uint8Array(4)]), {
          status: 200,
          headers: { "content-length": "100000000" },
        });
        Object.defineProperty(res, "url", { value: String(input) });
        return res;
      }) as typeof fetch;
      expect(await loadSnapshot(id, { fetch: { fetchFn: big } })).toEqual({ ok: false, reason: "too-large" });
    });
  });
});

describe("loadSnapshot progress (optional observer)", () => {
  const withHeader = (gz: Uint8Array, length: string | null): typeof fetch =>
    (async (input: Parameters<typeof fetch>[0]) => {
      const res = new Response(gz as BlobPart, {
        status: 200,
        ...(length === null ? {} : { headers: { "content-length": length } }),
      });
      Object.defineProperty(res, "url", { value: String(input) });
      return res;
    }) as typeof fetch;

  it("reports bytes received with the Content-Length as total, then the extracting phase, and the outcome is unchanged", async () => {
    const gz = repoTarball(ROOT, { "a.py": "1" });
    const seen: LoadProgress[] = [];
    const out = await loadSnapshot(id, {
      fetch: { fetchFn: withHeader(gz, String(gz.length)) },
      onProgress: (p) => void seen.push(p),
    });
    expect(out.ok).toBe(true);
    expect(seen[0]).toEqual({ phase: "downloading", done: 0 });
    expect(seen.at(-1)).toEqual({ phase: "extracting" });
    const middle = seen.slice(1, -1);
    expect(middle.length).toBeGreaterThan(0);
    for (const p of middle) expect(p).toMatchObject({ phase: "downloading", total: gz.length });
    expect(middle.at(-1)).toEqual({ phase: "downloading", done: gz.length, total: gz.length });
  });

  it("omits total when there is no Content-Length: no invented total", async () => {
    const gz = repoTarball(ROOT, { "a.py": "1" });
    const seen: LoadProgress[] = [];
    await loadSnapshot(id, { fetch: { fetchFn: withHeader(gz, null) }, onProgress: (p) => void seen.push(p) });
    const bytes = seen.filter((p) => p.phase === "downloading" && p.done > 0);
    expect(bytes.length).toBeGreaterThan(0);
    for (const p of bytes) expect(p).not.toHaveProperty("total");
    expect(bytes.at(-1)).toEqual({ phase: "downloading", done: gz.length });
  });

  it("a throwing observer never changes the outcome", async () => {
    const gz = repoTarball(ROOT, { "a.py": "1" });
    const out = await loadSnapshot(id, {
      fetch: { fetchFn: reply(gz) },
      onProgress: () => {
        throw new Error("observer");
      },
    });
    expect(out.ok).toBe(true);
  });

  it("a failed download reports no extracting phase", async () => {
    const seen: LoadProgress[] = [];
    const out = await loadSnapshot(id, { fetch: { fetchFn: reply(null, 404) }, onProgress: (p) => void seen.push(p) });
    expect(out).toEqual({ ok: false, reason: "not-found" });
    expect(seen).toEqual([{ phase: "downloading", done: 0 }]);
  });
});
