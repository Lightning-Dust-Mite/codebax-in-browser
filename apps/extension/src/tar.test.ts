import { describe, expect, it } from "vitest";
import { contentVerdict, DEFAULT_LIMITS, extractTar } from "./tar";

const enc = new TextEncoder();
const BLOCK = 512;

function octal(n: number, width: number): Uint8Array {
  return enc.encode(`${n.toString(8).padStart(width - 1, "0")}\0`);
}

/** One tar entry (header + padded body). `size` overrides the header size to build lying archives. */
function entry(
  name: string,
  body: Uint8Array | string = "",
  type = "0",
  opts: { size?: number; linkname?: string } = {},
): Uint8Array {
  const data = typeof body === "string" ? enc.encode(body) : body;
  const header = new Uint8Array(BLOCK);
  header.set(enc.encode(name).subarray(0, 100), 0);
  header.set(octal(0o644, 8), 100);
  header.set(octal(0, 8), 108);
  header.set(octal(0, 8), 116);
  header.set(octal(opts.size ?? data.length, 12), 124);
  header.set(octal(0, 12), 136);
  header.set(enc.encode("        "), 148);
  header[156] = type.charCodeAt(0);
  if (opts.linkname !== undefined) header.set(enc.encode(opts.linkname), 157);
  header.set(enc.encode("ustar\0" + "00"), 257);
  let sum = 0;
  for (const b of header) sum += b;
  header.set(enc.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
  const padded = new Uint8Array(Math.ceil(data.length / BLOCK) * BLOCK);
  padded.set(data);
  return concat([header, padded]);
}

function pax(records: Record<string, string>): Uint8Array {
  const parts = Object.entries(records).map(([k, v]) => {
    const body = ` ${k}=${v}\n`;
    let len = body.length + 1;
    while (`${len}${body}`.length !== len) len = `${len}${body}`.length;
    return `${len}${body}`;
  });
  return entry("PaxHeader", parts.join(""), "x");
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const END = new Uint8Array(BLOCK * 2);

function streamOf(bytes: Uint8Array, chunk = 700): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(at, at + chunk));
      at += chunk;
    },
  });
}

const tar = (...entries: Uint8Array[]) => concat([...entries, END]);
const text = (b: Uint8Array | undefined) => new TextDecoder().decode(b);

describe("extractTar: normal archives", () => {
  it("keeps regular files, strips the wrapper directory and reads across arbitrary chunk boundaries", async () => {
    const archive = tar(
      entry("repo-abc/", "", "5"),
      entry("repo-abc/src/a.py", "x = 1\n"),
      entry("repo-abc/README.md", "hi"),
    );
    for (const chunk of [1, 7, 511, 513, 100000]) {
      const r = await extractTar(streamOf(archive, chunk));
      expect(r.complete).toBe(true);
      expect([...r.files.keys()].sort()).toEqual(["README.md", "src/a.py"]);
      expect(text(r.files.get("src/a.py"))).toBe("x = 1\n");
      expect(r.skipped).toEqual([]);
    }
  });

  it("reads pax long paths, a global header and GNU long names", async () => {
    const long = `repo-abc/${"d/".repeat(30)}file.py`;
    const archive = tar(
      entry("pax_global_header", "52 comment=0123456789abcdef0123456789abcdef01234567\n", "g"),
      pax({ path: long }),
      entry("short", "A"),
      entry("././@LongLink", `repo-abc/gnu/${"n".repeat(120)}.py\0`, "L"),
      entry("short2", "B"),
    );
    const r = await extractTar(streamOf(archive));
    expect(r.complete).toBe(true);
    expect(text(r.files.get(`${"d/".repeat(30)}file.py`))).toBe("A");
    expect(text(r.files.get(`gnu/${"n".repeat(120)}.py`))).toBe("B");
  });

  it("works through a real gzip round trip", async () => {
    const pair = (s: CompressionStream | DecompressionStream) =>
      s as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
    const gz = streamOf(tar(entry("r/a.py", "ok")))
      .pipeThrough(pair(new CompressionStream("gzip")))
      .pipeThrough(pair(new DecompressionStream("gzip")));
    expect(text((await extractTar(gz)).files.get("a.py"))).toBe("ok");
  });

  it("applies the accept filter without buffering rejected data", async () => {
    const r = await extractTar(streamOf(tar(entry("r/a.py", "1"), entry("r/b.png", "2"))), {
      accept: (p) => p.endsWith(".py"),
    });
    expect([...r.files.keys()]).toEqual(["a.py"]);
    expect(r.skipped).toEqual([{ path: "b.png", reason: "filtered" }]);
  });
});

describe("extractTar: adversarial fixtures are skipped and reported, never kept", () => {
  const cases: [string, Uint8Array, string][] = [
    ["traversal", entry("repo/../../etc/passwd", "root"), "path-traversal"],
    ["traversal via pax", concat([pax({ path: "repo/a/../../../x" }), entry("ignored", "root")]), "path-traversal"],
    ["absolute path", entry("/etc/passwd", "root"), "absolute-path"],
    ["backslash", entry("repo\\evil.py", "x"), "bad-path"],
    ["control character", entry("repo/a\nb.py", "x"), "bad-path"],
    ["dot segment", entry("repo/./a.py", "x"), "bad-path"],
    ["empty segment", entry("repo//a.py", "x"), "bad-path"],
    ["symlink", entry("repo/link", "", "2", { linkname: "/etc/passwd" }), "symlink"],
    ["hardlink", entry("repo/hard", "", "1", { linkname: "repo/a.py" }), "hardlink"],
    ["character device", entry("repo/dev", "", "3"), "special-file"],
    ["fifo", entry("repo/fifo", "", "6"), "special-file"],
  ];
  for (const [label, fixture, reason] of cases) {
    it(`${label}: ${reason}`, async () => {
      const r = await extractTar(streamOf(tar(fixture, entry("repo/ok.py", "fine"))));
      expect(r.skipped.map((s) => s.reason)).toEqual([reason]);
      expect(r.files.size).toBe(1); // only ok.py survived and the stream stayed in sync after the bad entry
      expect(r.files.has("ok.py")).toBe(true);
      expect(r.complete).toBe(true);
    });
  }

  it("rejects undecodable names and over-long or over-deep paths", async () => {
    const bad = new Uint8Array([0x72, 0x2f, 0xff, 0xfe]);
    const header = entry("x", "1");
    header.set(bad, 0);
    header.fill(0, 4, 100);
    let sum = 0;
    header.fill(0x20, 148, 156);
    for (let i = 0; i < BLOCK; i++) sum += header[i] ?? 0;
    header.set(enc.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
    const deep = entry(`r/${"a/".repeat(60)}f.py`, "1");
    const r = await extractTar(streamOf(tar(header, deep, pax({ path: `r/${"x".repeat(2000)}` }), entry("p", "1"))), {
      limits: { maxDepth: 40 },
    });
    expect(r.skipped.map((s) => s.reason)).toEqual(["bad-encoding", "too-deep", "path-too-long"]);
    expect(r.files.size).toBe(0);
  });

  it("discards an over-size file while streaming and keeps going", async () => {
    const r = await extractTar(streamOf(tar(entry("r/big.bin", new Uint8Array(40_000)), entry("r/a.py", "1"))), {
      limits: { maxFileBytes: 10_000 },
    });
    expect(r.skipped).toEqual([{ path: "big.bin", reason: "file-too-large" }]);
    expect([...r.files.keys()]).toEqual(["a.py"]);
    expect(r.keptBytes).toBe(1);
  });

  it("a header that LIES about its size (pax size larger than the data) ends as corrupt, not as a hang or crash", async () => {
    const r = await extractTar(streamOf(concat([pax({ size: "999999999" }), entry("r/a.py", "tiny")])));
    expect(r.complete).toBe(false);
    expect(["corrupt", "max-stream-bytes", "max-kept-bytes"]).toContain(r.stopReason);
    expect(r.files.size).toBe(0);
  });

  it("rejects a bad checksum and a truncated archive as corrupt without keeping the partial entry", async () => {
    const good = entry("r/a.py", "1");
    const tampered = good.slice();
    tampered[0] = 0x7a;
    expect((await extractTar(streamOf(tar(tampered)))).stopReason).toBe("corrupt");
    const truncated = concat([entry("r/a.py", "x".repeat(2000))]).subarray(0, 700);
    const r = await extractTar(streamOf(truncated));
    expect(r.stopReason).toBe("corrupt");
    expect(r.files.size).toBe(0);
  });
});

describe("extractTar: caps give a visible partial state", () => {
  it("stops at max entries", async () => {
    const many = Array.from({ length: 10 }, (_, i) => entry(`r/f${String(i)}.py`, "1"));
    const r = await extractTar(streamOf(tar(...many)), { limits: { maxEntries: 4 } });
    expect(r).toMatchObject({ complete: false, stopReason: "max-entries" });
    expect(r.files.size).toBe(4);
  });

  it("stops at the kept-bytes cap", async () => {
    const r = await extractTar(streamOf(tar(entry("r/a", "x".repeat(600)), entry("r/b", "x".repeat(600)))), {
      limits: { maxKeptBytes: 1000 },
    });
    expect(r).toMatchObject({ complete: false, stopReason: "max-kept-bytes" });
    expect([...r.files.keys()]).toEqual(["a"]);
  });

  it("stops at the stream cap (decompression bomb): bytes are counted even when every entry is discarded", async () => {
    const bomb = tar(entry("r/huge.bin", new Uint8Array(200_000)));
    const r = await extractTar(streamOf(bomb), { limits: { maxFileBytes: 10, maxStreamBytes: 50_000 } });
    expect(r).toMatchObject({ complete: false, stopReason: "max-stream-bytes" });
    expect(r.streamBytes).toBeLessThan(60_000);
  });

  it("stops at the time cap using the injected clock", async () => {
    let t = 0;
    const r = await extractTar(streamOf(tar(entry("r/a", "1"), entry("r/b", "2")), 600), {
      limits: { maxMillis: 100 },
      now: () => (t += 60),
    });
    expect(r).toMatchObject({ complete: false, stopReason: "timeout" });
  });

  it("defaults are bounded numbers", () => {
    for (const v of Object.values(DEFAULT_LIMITS)) expect(Number.isFinite(v) && v > 0).toBe(true);
  });
});

describe("extractTar: cancellation", () => {
  it("acknowledges an abort on a stalled stream within 250 ms", async () => {
    const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) });
    const ctl = new AbortController();
    const started = performance.now();
    setTimeout(() => ctl.abort(), 20);
    const r = await extractTar(stalled, { signal: ctl.signal });
    expect(r).toMatchObject({ complete: false, stopReason: "aborted" });
    expect(performance.now() - started).toBeLessThan(250);
  });

  it("returns at once when already aborted", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const r = await extractTar(streamOf(tar(entry("r/a", "1"))), { signal: ctl.signal });
    expect(r).toMatchObject({ complete: false, stopReason: "aborted" });
    expect(r.files.size).toBe(0);
  });
});

describe("contentVerdict", () => {
  it("flags binary data and over-long lines, passes ordinary source", () => {
    expect(contentVerdict(enc.encode("def f():\n    return 1\n"))).toBe("ok");
    expect(contentVerdict(new Uint8Array([0x50, 0x4b, 0x00, 0x01]))).toBe("binary");
    expect(contentVerdict(enc.encode("x".repeat(1_000_001)))).toBe("long-line");
    expect(contentVerdict(enc.encode(`${"x".repeat(50)}\n`.repeat(100_000)))).toBe("ok");
  });
});
