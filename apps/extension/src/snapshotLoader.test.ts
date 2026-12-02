import { describe, expect, it } from "vitest";
import { loadSnapshot } from "./snapshotLoader";

const enc = new TextEncoder();
const BLOCK = 512;
const SHA = "a".repeat(40);

function entry(name: string, body: string, type = "0", linkname = ""): Uint8Array {
  const data = enc.encode(body);
  const header = new Uint8Array(BLOCK);
  const oct = (n: number, w: number) => enc.encode(`${n.toString(8).padStart(w - 1, "0")}\0`);
  header.set(enc.encode(name), 0);
  header.set(oct(0o644, 8), 100);
  header.set(oct(0, 8), 108);
  header.set(oct(0, 8), 116);
  header.set(oct(data.length, 12), 124);
  header.set(oct(0, 12), 136);
  header.set(enc.encode("        "), 148);
  header[156] = type.charCodeAt(0);
  header.set(enc.encode(linkname), 157);
  header.set(enc.encode("ustar\x0000"), 257);
  let sum = 0;
  for (const b of header) sum += b;
  header.set(enc.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
  const out = new Uint8Array(BLOCK + Math.ceil(data.length / BLOCK) * BLOCK);
  out.set(header);
  out.set(data, BLOCK);
  return out;
}

async function gzipTar(...entries: Uint8Array[]): Promise<Uint8Array> {
  const parts = [...entries, new Uint8Array(BLOCK * 2)];
  const raw = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    raw.set(p, at);
    at += p.length;
  }
  const pair = new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  const src = new Response(raw as BlobPart).body as ReadableStream<Uint8Array>;
  return new Uint8Array(await new Response(src.pipeThrough(pair)).arrayBuffer());
}

function reply(body: Uint8Array | null, status = 200): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const res = new Response(body === null ? null : (body as BlobPart), { status });
    Object.defineProperty(res, "url", { value: String(input) });
    return res;
  }) as typeof fetch;
}

describe("loadSnapshot", () => {
  it("reads files and reports what was skipped, by reason", async () => {
    const gz = await gzipTar(
      entry("r-abc/src/a.py", "x = 1\n"),
      entry("r-abc/link", "", "2", "/etc/passwd"),
      entry("r-abc/bin.dat", `\0${"x".repeat(20)}`),
    );
    const out = await loadSnapshot("o", "r", SHA, { fetch: { fetchFn: reply(gz) } });
    if (!out.ok) throw new Error(out.reason);
    expect([...out.files.keys()]).toEqual(["src/a.py"]);
    expect(out.coverage).toMatchObject({ complete: true, keptFiles: 1, skipped: 2 });
    expect(out.coverage.skippedByReason).toEqual({ symlink: 1, binary: 1 });
  });

  it("reports a cap as an incomplete read, not a smaller repository", async () => {
    const gz = await gzipTar(entry("r-abc/a.py", "1"), entry("r-abc/b.py", "2"), entry("r-abc/c.py", "3"));
    const out = await loadSnapshot("o", "r", SHA, {
      fetch: { fetchFn: reply(gz) },
      tar: { limits: { maxEntries: 2 } },
    });
    if (!out.ok) throw new Error(out.reason);
    expect(out.coverage.complete).toBe(false);
    expect(out.coverage.stopReason).toBe("max-entries");
  });

  it("maps fetch failures to typed reasons and carries retry and status details", async () => {
    const reasons = async (body: Uint8Array | null, status: number) =>
      loadSnapshot("o", "r", SHA, { fetch: { fetchFn: reply(body, status) } });
    expect(await reasons(null, 404)).toEqual({ ok: false, reason: "not-found" });
    expect(await reasons(null, 500)).toEqual({ ok: false, reason: "http-error", status: 500 });
    expect(await loadSnapshot("o", "r", "nope")).toEqual({ ok: false, reason: "invalid-target" });
    const limited = await reasons(null, 429);
    expect(limited).toMatchObject({ ok: false, reason: "rate-limited" });
  });

  it("reports an aborted download as aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const failing = (async () => {
      throw new DOMException("aborted", "AbortError");
    }) as unknown as typeof fetch;
    expect(await loadSnapshot("o", "r", SHA, { fetch: { fetchFn: failing }, signal: controller.signal })).toEqual({
      ok: false,
      reason: "aborted",
    });
  });

  it("reports an abort during extraction as a failed load, not an empty repository", async () => {
    const gz = await gzipTar(entry("r-abc/a.py", "1"));
    const controller = new AbortController();
    const inner = reply(gz);
    // the response arrives, then the caller cancels before the archive is read
    const fetchFn = (async (...args: Parameters<typeof fetch>) => {
      const res = await inner(...args);
      controller.abort();
      return res;
    }) as typeof fetch;
    const out = await loadSnapshot("o", "r", SHA, { fetch: { fetchFn }, signal: controller.signal });
    expect(out).toEqual({ ok: false, reason: "aborted" });
  });

  it("reports a streamed overflow of the compressed cap as too-large, not as a corrupt archive", async () => {
    const gz = await gzipTar(entry("r-abc/a.py", "x".repeat(4000)));
    const out = await loadSnapshot("o", "r", SHA, { fetch: { fetchFn: reply(gz), maxCompressedBytes: 50 } });
    expect(out).toEqual({ ok: false, reason: "too-large" });
  });

  it("keeps a truncated archive visible as an incomplete read", async () => {
    const gz = await gzipTar(entry("r-abc/a.py", "x".repeat(4000)));
    const out = await loadSnapshot("o", "r", SHA, { fetch: { fetchFn: reply(gz.subarray(0, gz.length - 12)) } });
    if (!out.ok) throw new Error(out.reason);
    expect(out.coverage.complete).toBe(false);
  });

  it("maps a declared oversize, an off-list final URL and a retry delay", async () => {
    const big = (async (input: Parameters<typeof fetch>[0]) => {
      const res = new Response(new Blob([new Uint8Array(4)]), {
        status: 200,
        headers: { "content-length": "999999999" },
      });
      Object.defineProperty(res, "url", { value: String(input) });
      return res;
    }) as typeof fetch;
    expect(await loadSnapshot("o", "r", SHA, { fetch: { fetchFn: big } })).toEqual({ ok: false, reason: "too-large" });
    const off = (async () => {
      const res = new Response(new Blob([new Uint8Array(4)]), { status: 200 });
      Object.defineProperty(res, "url", { value: "https://evil.example/x" });
      return res;
    }) as typeof fetch;
    expect(await loadSnapshot("o", "r", SHA, { fetch: { fetchFn: off } })).toEqual({
      ok: false,
      reason: "off-allowlist",
    });
    const limited = (async (input: Parameters<typeof fetch>[0]) => {
      const res = new Response(null, { status: 429, headers: { "retry-after": "7" } });
      Object.defineProperty(res, "url", { value: String(input) });
      return res;
    }) as typeof fetch;
    expect(await loadSnapshot("o", "r", SHA, { fetch: { fetchFn: limited } })).toEqual({
      ok: false,
      reason: "rate-limited",
      retryAfterMs: 7000,
    });
  });

  it("maps a non-abort fetch failure to network-error", async () => {
    const down = (async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    expect(await loadSnapshot("o", "r", SHA, { fetch: { fetchFn: down } })).toEqual({
      ok: false,
      reason: "network-error",
    });
  });
});
