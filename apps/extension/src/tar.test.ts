import { afterEach, describe, expect, it, vi } from "vitest";
import { contentVerdict, contentVerdictCooperative, DEFAULT_LIMITS, EXTRACT_YIELD_MS, extractTar } from "./tar";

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
  opts: { size?: number; linkname?: string; prefix?: string } = {},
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
  if (opts.prefix !== undefined) header.set(enc.encode(opts.prefix), 345);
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

describe("extractTar: hardening found in review", () => {
  it("applies the time cap to a STALLED stream with no signal (real timer, not only a check between chunks)", async () => {
    const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) });
    // The elapsed-time bound was a proxy for "a real timer ends a stalled read at the cap": drive that timer on a fake clock.
    vi.useFakeTimers();
    try {
      let settled = false;
      const done = extractTar(stalled, { limits: { maxMillis: 60 } }).then((r) => {
        settled = true;
        return r;
      });
      await vi.advanceTimersByTimeAsync(59);
      expect(settled).toBe(false); // the cap has not been reached yet
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true); // reached: the timer alone ended the stalled read
      expect(await done).toMatchObject({ complete: false, stopReason: "timeout" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not arm a timer above the setTimeout limit (it would overflow and fire at once)", async () => {
    const r = await extractTar(streamOf(tar(entry("r/a.py", "1"))), { limits: { maxMillis: 2 ** 32 } });
    expect(r.complete).toBe(true);
  });

  it("counts pax/global/long-name headers against maxEntries (metadata flood)", async () => {
    const flood = Array.from({ length: 50 }, () => entry("pax_global_header", "", "g"));
    const r = await extractTar(streamOf(tar(...flood, entry("r/a.py", "1"))), { limits: { maxEntries: 5 } });
    expect(r).toMatchObject({ complete: false, stopReason: "max-entries" });
  });

  it("keeps the first of a duplicate path and of a case-colliding path, and reports the later ones", async () => {
    const r = await extractTar(
      streamOf(tar(entry("r/a.py", "first"), entry("r/a.py", "second"), entry("r/A.py", "third"))),
    );
    expect(text(r.files.get("a.py"))).toBe("first");
    expect(r.files.size).toBe(1);
    expect(r.skipped).toEqual([
      { path: "a.py", reason: "duplicate-path" },
      { path: "A.py", reason: "case-collision" },
    ]);
  });

  it("collapses entries under different wrapper directories into one name and reports the second", async () => {
    const r = await extractTar(streamOf(tar(entry("A/x.py", "1"), entry("B/x.py", "2"))));
    expect(text(r.files.get("x.py"))).toBe("1");
    expect(r.skipped).toEqual([{ path: "x.py", reason: "duplicate-path" }]);
  });

  it("reports binary and over-long-line files in the coverage list instead of keeping them", async () => {
    const r = await extractTar(
      streamOf(
        tar(entry("r/b.bin", new Uint8Array([1, 0, 2])), entry("r/min.js", "x".repeat(300)), entry("r/a.py", "ok")),
      ),
      { maxLineBytes: 100 },
    );
    expect([...r.files.keys()]).toEqual(["a.py"]);
    expect(r.skipped).toEqual([
      { path: "b.bin", reason: "binary" },
      { path: "min.js", reason: "long-line" },
    ]);
    expect(r.keptBytes).toBe(2);
  });

  it("never throws for a throwing accept callback, and ignores undefined or invalid limits", async () => {
    const boom = await extractTar(streamOf(tar(entry("r/a.py", "1"))), {
      accept: () => {
        throw new Error("x");
      },
    });
    expect(boom).toMatchObject({ complete: false, stopReason: "corrupt" });
    const r = await extractTar(streamOf(tar(entry("r/a.py", "1"), entry("r/b.py", "2"))), {
      limits: { maxEntries: undefined, maxFileBytes: Number.NaN, maxDepth: -1 } as never,
    });
    expect(r.files.size).toBe(2);
  });

  it("treats a stream that ends without the end marker as truncated, not complete", async () => {
    const r = await extractTar(streamOf(concat([entry("r/a.py", "1")])));
    expect(r).toMatchObject({ complete: false, stopReason: "corrupt" });
    expect(r.files.has("a.py")).toBe(true); // what was fully read stays visible, flagged as partial
  });

  it("does not let a pax size or long name leak past a symlink to the next regular entry", async () => {
    const r = await extractTar(
      streamOf(tar(pax({ size: "5" }), entry("r/link", "", "2", { linkname: "x" }), entry("r/a.py", "123456789"))),
    );
    expect(text(r.files.get("a.py"))).toBe("123456789");
    const g = await extractTar(
      streamOf(tar(entry("L", "r/long.py\0", "L"), entry("r/dir", "", "5"), entry("r/a.py", "1"))),
    );
    expect([...g.files.keys()]).toEqual(["a.py"]);
  });

  it("reads the ustar prefix field and rejects traversal or absolute paths hidden in it", async () => {
    const ok = await extractTar(streamOf(tar(entry("a.py", "1", "0", { prefix: "r/pkg" }))));
    expect([...ok.files.keys()]).toEqual(["pkg/a.py"]);
    const bad = await extractTar(
      streamOf(tar(entry("a.py", "1", "0", { prefix: "r/../.." }), entry("b.py", "1", "0", { prefix: "/abs" }))),
    );
    expect(bad.skipped.map((s) => s.reason)).toEqual(["path-traversal", "absolute-path"]);
  });

  it("reports a backslash as bad-path even when the rest is a valid file name", async () => {
    const r = await extractTar(streamOf(tar(entry("r/dir\\evil.py", "x"))));
    expect(r.skipped).toEqual([{ path: JSON.stringify("r/dir\\evil.py"), reason: "bad-path" }]);
  });

  it("ends as corrupt on a negative pax size and on an oversize metadata record", async () => {
    expect((await extractTar(streamOf(tar(pax({ size: "-1" }), entry("r/a.py", "1"))))).stopReason).toBe("corrupt");
    const huge = entry("big", "x".repeat(10), "x", { size: 2_000_000 });
    expect((await extractTar(streamOf(tar(huge)))).stopReason).toBe("corrupt");
  });
});

describe("extractTar: cancellation", () => {
  it("acknowledges an abort on a stalled stream without waiting for any timer", async () => {
    const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) });
    const ctl = new AbortController();
    // The 250 ms bound was a proxy for "the abort itself unblocks the read": on a fake clock that never advances, no timer can help.
    vi.useFakeTimers();
    try {
      let settled = false;
      const done = extractTar(stalled, { signal: ctl.signal }).then((r) => {
        settled = true;
        return r;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false); // genuinely stalled
      ctl.abort();
      await vi.advanceTimersByTimeAsync(0); // flush promise jobs only; the clock does not move
      expect(settled).toBe(true);
      expect(await done).toMatchObject({ complete: false, stopReason: "aborted" });
    } finally {
      vi.useRealTimers();
    }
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

describe("contentVerdictCooperative: identical verdicts to the whole-buffer scan", () => {
  const never = (): boolean => false;
  const cases = (): Array<{ name: string; bytes: Uint8Array }> => {
    const out: Array<{ name: string; bytes: Uint8Array }> = [];
    const pieces = [
      [0x61],
      [0x0a],
      [0x0d, 0x0a],
      [0x0d],
      [0xc3, 0xa9],
      [0xe2, 0x82, 0xac],
      [0xf0, 0x9f, 0x98, 0x80],
      [0x00],
    ];
    let seed = 12345;
    const next = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let k = 0; k < 300; k++) {
      const bytes: number[] = [];
      const len = next(120);
      while (bytes.length < len)
        bytes.push(...(pieces[next(k % 3 === 0 ? pieces.length : pieces.length - 1)] as number[]));
      out.push({ name: `random-${k}`, bytes: Uint8Array.from(bytes) });
    }
    const rep = (n: number, b: number, tail: number[] = []): Uint8Array =>
      Uint8Array.from([...new Array<number>(n).fill(b), ...tail]);
    out.push(
      { name: "empty", bytes: new Uint8Array(0) },
      { name: "line of exactly max", bytes: rep(10, 0x78, [0x0a, 0x78]) },
      { name: "line of max+1", bytes: rep(11, 0x78, [0x0a]) },
      { name: "CRLF pair split", bytes: Uint8Array.from([0x78, 0x78, 0x78, 0x0d, 0x0a, 0x78, 0x78, 0x78, 0x0d, 0x0a]) },
      {
        name: "multi-byte split, long",
        bytes: Uint8Array.from([...new Array<number>(8).fill(0x78), 0xe2, 0x82, 0xac, 0xe2, 0x82, 0xac, 0x0a]),
      },
      {
        name: "NUL at index 8191",
        bytes: ((): Uint8Array => {
          const b = rep(9000, 0x61);
          b[8191] = 0;
          return b;
        })(),
      },
      {
        name: "NUL at index 8192",
        bytes: ((): Uint8Array => {
          const b = rep(9000, 0x61);
          b[8192] = 0;
          return b;
        })(),
      },
      {
        name: "NUL late, newline-broken lines",
        bytes: ((): Uint8Array => {
          const b = rep(9000, 0x61);
          b[8500] = 0;
          b[100] = 0x0a;
          return b;
        })(),
      },
    );
    return out;
  };
  it("agrees with contentVerdict for every slice size, including 1-byte slices and boundaries inside UTF-8, CRLF, NUL and a long line", async () => {
    for (const { name, bytes } of cases()) {
      for (const max of [1, 4, 10, 100_000]) {
        const whole = contentVerdict(bytes, max);
        for (const slice of [1, 2, 3, 5, 7, 8, 64, 8191, 8192]) {
          expect(await contentVerdictCooperative(bytes, max, never, slice), `${name} max=${max} slice=${slice}`).toBe(
            whole,
          );
        }
      }
    }
    // A deterministic sweep with no time assertion (serial 2.6 s, 5.0 s under parallel load): the timeout only guards a hang.
  }, 60_000);
  it("agrees at the default 64 KiB slice size on lines hugging the limit, with runs straddling the slice boundary", async () => {
    let seed = 99;
    const next = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return seed % n;
    };
    const BOUNDARY = 65_536;
    let okCases = 0;
    let longLineCrossing = 0;
    for (let k = 0; k < 60; k++) {
      const max = 50 + next(950);
      const bytes = new Uint8Array(2 * BOUNDARY + next(300));
      let at = 0;
      while (at < bytes.length) {
        // lines hug the limit WITHOUT exceeding it (content <= max-1, plus an optional CR counted in the run): the scan runs on
        const len = max - 4 + next(4);
        for (let i = 0; i < len && at < bytes.length; i++) bytes[at++] = next(7) === 0 ? 0xc3 : 0x78;
        if (at < bytes.length && next(4) === 0) bytes[at++] = 0x0d;
        if (at < bytes.length) bytes[at++] = 0x0a;
      }
      if (k % 5 === 0) bytes[8192 + next(60_000)] = 0; // NUL beyond the 8 KiB head: not binary
      const start = BOUNDARY - 1 - next(max - 1); // a run starting here covers byte 65,535 and 65,536
      if (k % 3 === 1) {
        bytes[start - 1] = 0x0a;
        bytes.fill(0x78, start, start + max + 1); // one over-limit run (max+1) straddling the boundary
      }
      if (k % 3 === 2) {
        bytes[start - 1] = 0x0a; // exactly max bytes between two newlines, straddling the boundary: still ok
        bytes.fill(0x78, start, start + max);
        bytes[start + max] = 0x0a;
      }
      const whole = contentVerdict(bytes, max);
      expect(await contentVerdictCooperative(bytes, max, never), `case ${k} max=${max}`).toBe(whole);
      if (whole === "ok") okCases += 1;
      if (whole === "long-line") {
        let run = 0;
        let position = 0;
        for (; position < bytes.length; position++) {
          run = bytes[position] === 0x0a ? 0 : run + 1;
          if (run > max) break;
        }
        if (position >= BOUNDARY) longLineCrossing += 1;
      }
    }
    // guard against a vacuous generator: the scans must run past the slice boundary and reach both verdicts there
    expect(okCases).toBeGreaterThanOrEqual(15);
    expect(longLineCrossing).toBeGreaterThanOrEqual(15);
  });
  it("agrees on a 200 KiB file across the default slice size", async () => {
    const lines = `${"y".repeat(99)}\n`.repeat(2048);
    const bytes = enc.encode(lines);
    expect(await contentVerdictCooperative(bytes, 100_000, never)).toBe("ok");
    const bad = enc.encode(`${lines}${"z".repeat(100_001)}`);
    expect(await contentVerdictCooperative(bad, 100_000, never)).toBe(contentVerdict(bad, 100_000));
    expect(contentVerdict(bad, 100_000)).toBe("long-line");
  });
  it("without a stop predicate is the plain contentVerdict", async () => {
    expect(await contentVerdictCooperative(enc.encode("a\n"), undefined, undefined)).toBe("ok");
  });
});

describe("extractTar: onRoot and cancel", () => {
  const archive = tar(entry("repo-abc/", "", "5"), entry("repo-abc/a.py", "1"), entry("other-def/b.py", "2"));
  it("stops with root-mismatch at the first entry whose wrapper directory is refused, keeping nothing after it", async () => {
    const seen: string[] = [];
    const r = await extractTar(streamOf(archive), {
      onRoot: (root) => {
        seen.push(root);
        return root === "repo-abc";
      },
    });
    expect(r.stopReason).toBe("root-mismatch");
    expect(r.complete).toBe(false);
    expect([...r.files.keys()]).toEqual(["a.py"]);
    expect(seen).toContain("other-def");
  });
  it("treats a throwing onRoot as a refusal", async () => {
    const r = await extractTar(streamOf(archive), {
      onRoot: () => {
        throw new Error("boom");
      },
    });
    expect(r.stopReason).toBe("root-mismatch");
  });
  it("stops with aborted when the cancel token turns true, polled per entry", async () => {
    let n = 0;
    const r = await extractTar(streamOf(archive), { cancel: { isCancellationRequested: () => ++n > 2 } });
    expect(r.stopReason).toBe("aborted");
    expect(r.complete).toBe(false);
  });
});

describe("extractTar: event-loop yield between chunks (CIB-26 cancel latency)", () => {
  // A pure-JS source resolves every read through microtasks, as a JS inflater does, so a queued MessageChannel message (the
  // service worker's cancel) can only run if extractTar itself gives the event loop a turn. Node's DecompressionStream is not
  // used: zlib runs on a thread pool there, which hides the starvation.
  const files = Array.from({ length: 300 }, (_, i) => entry(`r/f${i}.ts`, "x"));
  const archive = tar(...files);

  function run(clockStep: number) {
    let cancelled = false;
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      cancelled = true;
      channel.port1.close();
    };
    channel.port2.postMessage(0);
    let pulls = 0;
    let at = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          if (at >= archive.length) return controller.close();
          controller.enqueue(archive.subarray(at, at + BLOCK));
          at += BLOCK;
        },
      },
      { highWaterMark: 0 },
    );
    let clock = 0;
    const result = extractTar(stream, {
      now: () => {
        clock += clockStep;
        return clock;
      },
      cancel: { isCancellationRequested: () => cancelled },
    });
    return { result, pulls: () => pulls, cancelled: () => cancelled };
  }

  it("a cancel message queued before the run is observed within about one yield interval of chunks", async () => {
    const r = run(1);
    const out = await r.result;
    expect(out.stopReason).toBe("aborted");
    expect(out.complete).toBe(false);
    expect(r.pulls()).toBeLessThanOrEqual(EXTRACT_YIELD_MS + 5); // one yield interval at 1 ms per clock read, plus the chunks around the yield
  });

  describe("yield primitive", () => {
    const g = globalThis as { scheduler?: unknown };
    const had = Object.hasOwn(globalThis, "scheduler");
    const saved = g.scheduler;
    afterEach(() => {
      if (had) g.scheduler = saved;
      else delete g.scheduler;
    });

    it("uses a background-priority scheduler.postTask turn when the scheduler exists", async () => {
      const calls: unknown[] = [];
      g.scheduler = {
        postTask: (cb: () => void, options: unknown) => {
          calls.push(options);
          return Promise.resolve().then(cb);
        },
      };
      const r = run(EXTRACT_YIELD_MS);
      const out = await r.result;
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every((o) => JSON.stringify(o) === '{"priority":"background"}')).toBe(true);
      expect(out.complete).toBe(true); // the stub task is a microtask, so the queued cancel message never ran
    });

    it("falls back to a MessageChannel turn when scheduler.postTask is absent", async () => {
      g.scheduler = {};
      const r = run(EXTRACT_YIELD_MS);
      const out = await r.result;
      expect(out.stopReason).toBe("aborted");
    });

    it("falls back to a MessageChannel turn when there is no scheduler at all", async () => {
      delete g.scheduler;
      const r = run(EXTRACT_YIELD_MS);
      const out = await r.result;
      expect(out.stopReason).toBe("aborted");
    });
  });

  it("yields as soon as the injected clock has advanced a full yield interval since the last turn", async () => {
    const r = run(EXTRACT_YIELD_MS);
    const out = await r.result;
    expect(out.stopReason).toBe("aborted");
    expect(r.pulls()).toBeLessThanOrEqual(3);
  });

  it("does not yield while the clock advance stays under the yield interval", async () => {
    const r = run(0.001); // 300 entries take far fewer than 25 000 clock reads, so the total advance stays under the interval
    const out = await r.result;
    expect(out.complete).toBe(true);
    expect(r.cancelled()).toBe(false);
  });

  it("a clock that never advances never yields, so the queued message does not run during the extraction", async () => {
    const r = run(0);
    const out = await r.result;
    expect(out.complete).toBe(true);
    expect(r.cancelled()).toBe(false);
    expect(out.files.size).toBe(files.length);
  });
});
