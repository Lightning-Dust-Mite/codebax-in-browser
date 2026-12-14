import { describe, expect, it } from "vitest";
import { concat, entry, gnuLongName, gzip, pax, repoTarball, tarball } from "../../tests/support/tarWriter";
import { extractSnapshot } from "./extract";
import { makeSnapshotIdentity, type SnapshotIdentity } from "./identity";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";
const ROOT = `repo-${SHA}`;
const id = makeSnapshotIdentity({ repoId: 42, sha: SHA, owner: "octo", repo: "repo" }) as SnapshotIdentity;
const dec = new TextDecoder();

/** Wrap entries (already prefixed with the root by the caller) as a gzipped archive. */
const archive = (...entries: Uint8Array[]): Uint8Array => gzip(tarball(entries));
const file = (path: string, body = "x = 1\n", root = ROOT): Uint8Array => entry({ name: `${root}/${path}`, body });
const dir = (root = ROOT): Uint8Array => entry({ name: `${root}/`, type: "5" });

describe("extractSnapshot: positive", () => {
  it("keeps allowlisted sources and configs in sorted order, strips the wrapper, ignores everything else", async () => {
    const out = await extractSnapshot(
      repoTarball(ROOT, {
        "src/b.ts": "export const b = 1;",
        "src/a.py": "a = 1\n",
        "src/types.d.ts": "export {};",
        "src/stub.pyi": "x: int",
        "tsconfig.json": "{}",
        "tsconfig.build.json": "{}",
        "packages/x/package.json": "{}",
        "README.md": "# hi",
        "logo.png": "binary",
        "package-lock.json": "{}",
        ".github/workflows/ci.yml": "on: push",
      }),
      id,
    );
    expect(out.status).toBe("complete");
    if (out.status !== "complete") return;
    expect([...out.files.keys()]).toEqual([
      "packages/x/package.json",
      "src/a.py",
      "src/b.ts",
      "src/stub.pyi",
      "src/types.d.ts",
      "tsconfig.build.json",
      "tsconfig.json",
    ]);
    expect(dec.decode(out.files.get("src/a.py"))).toBe("a = 1\n");
    expect(out.coverage.ignoredByReason).toEqual({ "not-allowlisted": 4 });
    expect(out.coverage.droppedByReason).toEqual({});
    expect(out.identity).toEqual(id);
  });

  it("is deterministic: the same archive gives identical key order and bytes", async () => {
    const gz = repoTarball(ROOT, { "z.ts": "1", "a.ts": "2", "m/n.ts": "3" });
    const a = await extractSnapshot(gz, id);
    const b = await extractSnapshot(gz, id);
    if (a.status !== "complete" || b.status !== "complete") throw new Error("expected complete");
    expect([...a.files.keys()]).toEqual(["a.ts", "m/n.ts", "z.ts"]);
    expect([...a.files]).toEqual([...b.files]);
  });

  it("accepts both wrapper spellings (repo-<sha> and owner-repo-<sha>) and reads pax and GNU long names", async () => {
    const long = `${"dir12345/".repeat(15)}deep.ts`;
    const gz = gzip(
      tarball([
        dir(`octo-repo-${SHA}`),
        pax({ path: `octo-repo-${SHA}/pax/${"p".repeat(120)}.ts` }),
        entry({ name: "PaxPlaceholder", body: "1" }),
        gnuLongName(`octo-repo-${SHA}/${long}`),
        entry({ name: "placeholder", body: "2" }),
      ]),
    );
    const out = await extractSnapshot(gz, id);
    expect(out.status).toBe("complete");
    if (out.status !== "complete") return;
    expect([...out.files.keys()].sort()).toEqual([long, `pax/${"p".repeat(120)}.ts`].sort());
  });
});

describe("extractSnapshot: identity", () => {
  it("refuses a wrong top-level SHA (release blocking)", async () => {
    const out = await extractSnapshot(repoTarball(`repo-${OTHER}`, { "a.ts": "1" }), id);
    expect(out).toMatchObject({ status: "refused", reason: "wrong-commit" });
    expect("files" in out).toBe(false);
  });

  it.each([
    ["no sha", "repo"],
    ["short sha", `repo-${SHA.slice(0, 7)}`],
    ["upper-case sha", `repo-${SHA.toUpperCase()}`],
    ["sha as a prefix only", `${SHA}-repo`],
    ["sha plus suffix", `repo-${SHA}-evil`],
  ])("refuses a wrapper with %s", async (_n, root) => {
    expect(await extractSnapshot(repoTarball(root, { "a.ts": "1" }), id)).toMatchObject({
      status: "refused",
      reason: "wrong-commit",
    });
  });

  it("refuses an archive with a second top-level directory carrying another commit", async () => {
    const out = await extractSnapshot(archive(dir(), file("a.ts"), file("b.ts", "1", `repo-${OTHER}`)), id);
    expect(out).toMatchObject({ status: "refused", reason: "wrong-commit" });
  });

  it("refuses a second top-level directory even when it also carries the requested SHA (one wrapper only)", async () => {
    const out = await extractSnapshot(archive(dir(), file("a.ts"), file("b.ts", "1", `evil-${SHA}`)), id);
    expect(out).toMatchObject({ status: "refused", reason: "wrong-commit" });
    expect("files" in out).toBe(false);
  });

  it("refuses a drive-letter path whatever its extension", async () => {
    for (const name of [`${ROOT}/C:/x.md`, `${ROOT}/c:evil.png`]) {
      expect(await extractSnapshot(archive(dir(), entry({ name, body: "1" }), file("ok.py")), id)).toMatchObject({
        status: "refused",
        reason: "drive-letter",
      });
    }
  });

  it("refuses a wrong-commit archive even when it holds no source file (only the wrapper directory)", async () => {
    expect(await extractSnapshot(archive(dir(`repo-${OTHER}`)), id)).toMatchObject({ reason: "wrong-commit" });
  });

  it("refuses an invalid identity without reading the archive", async () => {
    const bad = { ...id, sha: SHA.toUpperCase() };
    expect(await extractSnapshot(repoTarball(ROOT, {}), bad)).toMatchObject({
      status: "refused",
      reason: "bad-identity",
    });
    expect(await extractSnapshot(repoTarball(ROOT, {}), { ...id, repoId: 0 })).toMatchObject({
      reason: "bad-identity",
    });
  });
});

describe("extractSnapshot: hostile paths refuse the archive", () => {
  it.each([
    ["traversal", `${ROOT}/../../etc/passwd.py`, "path-traversal"],
    ["traversal in the middle", `${ROOT}/a/../../b.py`, "path-traversal"],
    ["absolute", "/etc/passwd.py", "absolute-path"],
    ["backslash", `${ROOT}/a\\b.py`, "bad-path"],
    ["backslash traversal", `${ROOT}\\..\\x.py`, "bad-path"],
    ["empty segment", `${ROOT}/a//b.py`, "bad-path"],
    ["dot segment", `${ROOT}/./b.py`, "bad-path"],
    ["control character", `${ROOT}/a\u0007b.py`, "bad-path"],
    ["drive letter", `${ROOT}/C:/win.py`, null],
  ])("%s", async (_n, name, reason) => {
    const out = await extractSnapshot(archive(dir(), entry({ name, body: "1" }), file("ok.py")), id);
    if (reason === null) {
      // `C:/win.py` below the wrapper is a drive-letter-looking path, not an absolute one.
      expect(out).toMatchObject({ status: "refused", reason: "drive-letter" });
    } else {
      expect(out).toMatchObject({ status: "refused", reason });
    }
    expect("files" in out).toBe(false);
  });

  it("refuses a pax path that smuggles traversal behind an innocent ustar name", async () => {
    const out = await extractSnapshot(
      archive(dir(), pax({ path: `${ROOT}/../../x.py` }), entry({ name: "innocent.py", body: "1" })),
      id,
    );
    expect(out).toMatchObject({ status: "refused", reason: "path-traversal" });
  });

  it("refuses a pax path containing NUL (a C reader would stop at it and see an innocent name)", async () => {
    const name = new Uint8Array([
      ...new TextEncoder().encode(`${ROOT}/ok.py`),
      0,
      ...new TextEncoder().encode("/../../x"),
    ]);
    const out = await extractSnapshot(
      archive(dir(), pax({ path: name }), entry({ name: "innocent.py", body: "1" })),
      id,
    );
    expect(out).toMatchObject({ status: "refused", reason: "bad-path" });
  });

  it("refuses a GNU long name with traversal", async () => {
    const out = await extractSnapshot(
      archive(dir(), gnuLongName(`${ROOT}/${"a/".repeat(80)}../../../x.py`), entry({ name: "i", body: "1" })),
      id,
    );
    expect(out).toMatchObject({ status: "refused", reason: "path-traversal" });
  });

  it("refuses a non-UTF-8 name", async () => {
    const name = new Uint8Array([
      ...new TextEncoder().encode(`${ROOT}/`),
      0xff,
      0xfe,
      ...new TextEncoder().encode(".py"),
    ]);
    expect(await extractSnapshot(archive(dir(), entry({ name, body: "1" })), id)).toMatchObject({
      status: "refused",
      reason: "bad-encoding",
    });
  });

  it("refuses exact duplicate paths (ambiguous content) but only flags case-fold collisions as partial", async () => {
    const dup = await extractSnapshot(archive(dir(), file("a.py", "1"), file("a.py", "2")), id);
    expect(dup).toMatchObject({ status: "refused", reason: "duplicate-path" });
    const dup2 = await extractSnapshot(archive(dir(), file("a/b.ts", "1"), file("a/b.ts", "2")), id);
    expect(dup2).toMatchObject({ status: "refused", reason: "duplicate-path" });
    const mixed = await extractSnapshot(
      archive(dir(), file("Util.ts", "1"), file("util.ts", "2"), file("UTIL.ts", "3")),
      id,
    );
    expect(mixed.status).toBe("partial");
    if (mixed.status !== "partial") return;
    expect([...mixed.files.keys()]).toEqual(["Util.ts"]); // first in archive order wins, deterministically
    expect(mixed.coverage.droppedByReason).toEqual({ "case-collision": 2 });
  });

  it("refuses two entries that collide after dropping the wrapper only by a dot-segment spelling", async () => {
    const out = await extractSnapshot(
      archive(dir(), file("a.py", "1"), entry({ name: `${ROOT}/./a.py`, body: "2" })),
      id,
    );
    expect(out).toMatchObject({ status: "refused", reason: "bad-path" });
  });
});

describe("extractSnapshot: links are listed and never materialised", () => {
  it("drops a symlink to /etc/passwd and a source-named symlink makes the snapshot partial", async () => {
    const out = await extractSnapshot(
      archive(
        dir(),
        entry({ name: `${ROOT}/passwd`, type: "2", linkname: "/etc/passwd" }),
        entry({ name: `${ROOT}/evil.py`, type: "2", linkname: "/etc/passwd" }),
        entry({ name: `${ROOT}/ok.py`, body: "1" }),
      ),
      id,
    );
    expect(out.status).toBe("partial");
    if (out.status !== "partial") return;
    expect([...out.files.keys()]).toEqual(["ok.py"]);
    expect(out.coverage.droppedByReason).toEqual({ symlink: 1 });
    expect(out.coverage.ignoredByReason).toEqual({ symlink: 1 });
    expect(out.coverage.skipped).toEqual([
      { path: "passwd", reason: "symlink" },
      { path: "evil.py", reason: "symlink" },
    ]);
  });

  it("a non-source symlink alone does not make an otherwise complete snapshot partial", async () => {
    const out = await extractSnapshot(
      archive(dir(), entry({ name: `${ROOT}/latest`, type: "2", linkname: "v1" }), file("a.py")),
      id,
    );
    expect(out.status).toBe("complete");
  });

  it("drops hardlinks, devices and fifos without reading data", async () => {
    const out = await extractSnapshot(
      archive(
        dir(),
        entry({ name: `${ROOT}/h.py`, type: "1", linkname: `${ROOT}/ok.py` }),
        entry({ name: `${ROOT}/dev.py`, type: "3" }),
        entry({ name: `${ROOT}/blk.py`, type: "4" }),
        entry({ name: `${ROOT}/fifo.py`, type: "6" }),
        file("ok.py"),
      ),
      id,
    );
    expect(out.status).toBe("partial");
    if (out.status !== "partial") return;
    expect([...out.files.keys()]).toEqual(["ok.py"]);
    expect(out.coverage.droppedByReason).toEqual({ hardlink: 1, "special-file": 3 });
  });

  it("a symlink entry cannot smuggle bytes: its body is skipped, not kept", async () => {
    const out = await extractSnapshot(
      archive(dir(), entry({ name: `${ROOT}/s.py`, type: "2", body: "secret = 1\n", linkname: "x" })),
      id,
    );
    expect(out.status).toBe("partial");
    if (out.status === "partial") expect(out.files.size).toBe(0);
  });
});

describe("extractSnapshot: size and shape limits", () => {
  it("drops a file over the per-file cap (partial) and keeps the rest", async () => {
    const out = await extractSnapshot(archive(dir(), file("big.py", "x".repeat(5000)), file("ok.py")), id, {
      limits: { maxFileBytes: 4096 },
    });
    expect(out.status).toBe("partial");
    if (out.status !== "partial") return;
    expect([...out.files.keys()]).toEqual(["ok.py"]);
    expect(out.coverage.droppedByReason).toEqual({ "file-too-large": 1 });
  });

  it("uses 4 MiB as the default per-file cap", async () => {
    const out = await extractSnapshot(
      archive(
        dir(),
        file("at.py", `${`${"#".repeat(999)}\n`.repeat(4194)}${"#".repeat(304)}`),
        file("over.py", `${"#".repeat(900)}\n`.repeat(5000)),
      ),
      id,
      { limits: { maxRatio: 100_000 } }, // this content is highly repetitive; the ratio cap is not under test here
    );
    if (out.status === "refused" || out.status === "cancelled") throw new Error(out.status);
    expect(out.files.has("at.py")).toBe(true);
    expect(out.files.has("over.py")).toBe(false);
    expect(out.coverage.droppedByReason).toEqual({ "file-too-large": 1 });
  });

  it("stops at the total kept-bytes cap and reports a partial snapshot", async () => {
    const out = await extractSnapshot(
      archive(dir(), file("a.py", "1".repeat(100)), file("b.py", "1".repeat(100)), file("c.py", "1".repeat(100))),
      id,
      {
        limits: { maxKeptBytes: 250 },
      },
    );
    expect(out.status).toBe("partial");
    if (out.status !== "partial") return;
    expect([...out.files.keys()]).toEqual(["a.py", "b.py"]);
    expect(out.coverage.limits.keptBytesCapped).toBe(true);
  });

  it("drops over-deep and over-long paths (partial), keeps the rest", async () => {
    const out = await extractSnapshot(
      archive(
        dir(),
        file(`${"d/".repeat(10)}x.py`),
        pax({ path: `${ROOT}/${"n".repeat(80)}/${"m".repeat(80)}.py` }),
        entry({ name: "placeholder.py", body: "1" }),
        file("ok.py"),
      ),
      id,
      { limits: { maxDepth: 5, maxPathBytes: 100 } },
    );
    expect(out.status).toBe("partial");
    if (out.status !== "partial") return;
    expect([...out.files.keys()]).toEqual(["ok.py"]);
    expect(out.coverage.droppedByReason).toEqual({ "too-deep": 1, "path-too-long": 1 });
  });

  it("handles deep nesting at the cap and refuses nothing for it", async () => {
    const path = `${"d/".repeat(38)}x.py`; // 39 segments below the wrapper, cap 40
    const out = await extractSnapshot(
      archive(dir(), pax({ path: `${ROOT}/${path}` }), entry({ name: "placeholder.py", body: "1" })),
      id,
    );
    expect(out.status).toBe("complete");
  });

  it("refuses an archive with too many entries (default cap 100 000), without building the map", async () => {
    const entries = [dir()];
    for (let i = 0; i < 100_001; i++) entries.push(entry({ name: `${ROOT}/d/${i}.ts` }));
    const out = await extractSnapshot(archive(...entries), id);
    expect(out).toMatchObject({ status: "refused", reason: "too-many-entries" });
  }, 60_000);

  it("keeps 100 000 tiny allowlisted entries when they are within the cap", async () => {
    const entries = [dir()];
    for (let i = 0; i < 100_000 - 1; i++) entries.push(entry({ name: `${ROOT}/d/${i}.ts`, body: "1" }));
    const out = await extractSnapshot(archive(...entries), id);
    expect(out.status).toBe("complete");
    if (out.status === "complete") expect(out.files.size).toBe(99_999);
  }, 60_000);

  it("drops binary and minified-looking files that carry a source extension, as partial", async () => {
    const out = await extractSnapshot(
      archive(
        dir(),
        entry({ name: `${ROOT}/bin.js`, body: new Uint8Array([1, 0, 2]) }),
        file("min.js", "x".repeat(200)),
        file("ok.js", "1"),
      ),
      id,
      {
        limits: { maxLineBytes: 100 },
      },
    );
    expect(out.status).toBe("partial");
    if (out.status === "partial") expect(out.coverage.droppedByReason).toEqual({ binary: 1, "long-line": 1 });
  });

  it("drops a non-NFC path as partial", async () => {
    const out = await extractSnapshot(archive(dir(), file("cafe\u0301.py"), file("ok.py")), id);
    expect(out.status).toBe("partial");
    if (out.status === "partial") expect(out.coverage.droppedByReason).toEqual({ "non-canonical-path": 1 });
  });
});

describe("extractSnapshot: corrupt and lying archives", () => {
  it("refuses a truncated archive (no end marker)", async () => {
    const out = await extractSnapshot(gzip(tarball([dir(), file("a.py")], false)), id);
    expect(out).toMatchObject({ status: "refused", reason: "corrupt-archive" });
  });

  it("refuses a truncated gzip stream", async () => {
    const full = repoTarball(ROOT, { "a.py": "x".repeat(50_000) });
    const out = await extractSnapshot(full.subarray(0, Math.floor(full.length / 2)), id);
    expect(out).toMatchObject({ status: "refused", reason: "corrupt-archive" });
  });

  it("refuses bytes that are not gzip", async () => {
    expect(await extractSnapshot(new TextEncoder().encode("not a gzip stream at all"), id)).toMatchObject({
      status: "refused",
      reason: "corrupt-archive",
    });
    expect(await extractSnapshot(new Uint8Array(0), id)).toMatchObject({
      status: "refused",
      reason: "corrupt-archive",
    });
  });

  it("refuses a header whose claimed size exceeds the data actually present", async () => {
    const lying = entry({ name: `${ROOT}/huge.py`, body: "tiny", size: 3_000_000_000 });
    const out = await extractSnapshot(archive(dir(), lying), id);
    expect(out.status).toBe("refused"); // 3 GB claimed, a few KB delivered: never allocated, never "kept"
    if (out.status === "refused") expect(out.reason).toBe("corrupt-archive");
  });

  it("refuses a bad header checksum", async () => {
    const e = entry({ name: `${ROOT}/a.py`, body: "1" });
    e[10] = (e[10] ?? 0) ^ 0xff;
    expect(await extractSnapshot(archive(dir(), e), id)).toMatchObject({ reason: "corrupt-archive" });
  });
});

describe("extractSnapshot: decompression bombs", () => {
  it("refuses a gzip bomb by ratio before inflating it", async () => {
    // A valid tar prefix, then a 100 MiB entry of zeros: gzips to ~100 KB (ratio ~1000, deflate's own maximum is 1032).
    const blob = entry({ name: `${ROOT}/blob.bin`, body: new Uint8Array(100 * 1024 * 1024) });
    const gz = gzip(tarball([dir(), blob]));
    expect(gz.length).toBeLessThan(200_000);
    const out = await extractSnapshot(gz, id);
    expect(out).toMatchObject({ status: "refused", reason: "gzip-bomb" });
    // Stopped at the ratio cap (200 x the compressed size, never the 100 MiB), not after inflating everything.
    expect(out.coverage.inflatedBytes).toBeLessThanOrEqual(Math.max(4 * 1024 * 1024, gz.length * 200));
    expect(out.coverage.inflatedBytes).toBeLessThan(50 * 1024 * 1024);
  }, 60_000);

  it("refuses a bomb made of zeros alone: an all-zero tar proves nothing about its commit", async () => {
    const out = await extractSnapshot(gzip(new Uint8Array(50 * 1024 * 1024)), id);
    expect(out.status).toBe("refused"); // ratio cap while draining; never "complete"
    expect(["gzip-bomb", "missing-root"]).toContain((out as { reason: string }).reason);
  }, 60_000);

  it("refuses an empty tar (end marker only) and a tar with no wrapper directory", async () => {
    expect(await extractSnapshot(gzip(tarball([])), id)).toMatchObject({ reason: "missing-root" });
  });

  it("applies the ratio cap to a tar whose content is huge but valid", async () => {
    const body = "#".repeat(4_000_000).replace(/(.{100})/g, "$1\n");
    const entries = [dir()];
    for (let i = 0; i < 3; i++) entries.push(file(`f${i}.py`, body));
    const out = await extractSnapshot(archive(...entries), id, { limits: { maxRatio: 2, maxFileBytes: 10_000_000 } });
    expect(out).toMatchObject({ status: "refused", reason: "gzip-bomb" });
  }, 60_000);

  it("the absolute inflated cap yields a partial snapshot with the flag, not a refusal", async () => {
    const out = await extractSnapshot(
      archive(dir(), file("a.py", "1".repeat(1000)), file("b.py", "2".repeat(1000)), file("c.py", "3".repeat(100_000))),
      id,
      { limits: { maxInflatedBytes: 6000, maxRatio: 1_000_000 } },
    );
    expect(out.status).toBe("partial");
    if (out.status !== "partial") return;
    expect(out.coverage.limits.inflatedCapped).toBe(true);
    expect([...out.files.keys()]).toEqual(["a.py", "b.py"]);
  });
});

describe("extractSnapshot: cancellation", () => {
  it("returns cancelled before reading when already cancelled", async () => {
    const out = await extractSnapshot(repoTarball(ROOT, { "a.py": "1" }), id, {
      cancel: { isCancellationRequested: () => true },
    });
    expect(out.status).toBe("cancelled");
    expect("files" in out).toBe(false);
  });

  it("a cancel on the very last poll of an unsorted 3000-file extraction returns cancelled with no files", async () => {
    const entries = [dir()];
    for (let i = 0; i < 3000; i++) entries.push(file(`f${String(2999 - i).padStart(4, "0")}.py`, "1")); // unsorted: the sort really runs
    const gz = archive(...entries);
    let total = 0;
    const done = await extractSnapshot(gz, id, { cancel: { isCancellationRequested: () => ++total < 0 } });
    expect(done.status).toBe("complete"); // uncancelled control: same archive, same poll sequence
    let polls = 0;
    const out = await extractSnapshot(gz, id, { cancel: { isCancellationRequested: () => ++polls >= total } }); // only the last poll, in the sort
    expect(out.status).toBe("cancelled");
    expect("files" in out).toBe(false);
  });

  it("polls per entry and per chunk and returns cancelled with no files", async () => {
    const entries = [dir()];
    for (let i = 0; i < 2000; i++) entries.push(file(`f${i}.py`, "1"));
    let polls = 0;
    const out = await extractSnapshot(archive(...entries), id, {
      cancel: { isCancellationRequested: () => ++polls > 50 },
    });
    expect(out.status).toBe("cancelled");
    expect(polls).toBeLessThan(200); // stopped promptly, not after the whole archive
    expect("files" in out).toBe(false);
  });
});

describe("extractSnapshot: gzip integrity and hygiene", () => {
  const good = (): Uint8Array => repoTarball(ROOT, { "a.py": "1\n" });
  const cat = (...p: Uint8Array[]): Uint8Array => concat(p);

  it("accepts the untouched archive (control)", async () => {
    expect((await extractSnapshot(good(), id)).status).toBe("complete");
  });

  it.each([
    ["trailing garbage after the gzip member", () => cat(good(), new Uint8Array([1, 2, 3, 4, 5]))],
    [
      "a flipped CRC32",
      () => {
        const g = good();
        g[g.length - 8] = (g[g.length - 8] ?? 0) ^ 0xff;
        return g;
      },
    ],
    [
      "a flipped ISIZE",
      () => {
        const g = good();
        g[g.length - 1] = (g[g.length - 1] ?? 0) ^ 0xff;
        return g;
      },
    ],
    ["a truncated trailer", () => good().subarray(0, good().length - 4)],
    ["a second gzip member carrying data", () => cat(good(), gzip(new TextEncoder().encode("smuggled payload")))],
  ])("refuses %s as corrupt-archive", async (_n, make) => {
    const out = await extractSnapshot(make(), id);
    expect(out).toMatchObject({ status: "refused", reason: "corrupt-archive" });
  });

  it("refuses non-zero bytes after the tar end marker even inside a valid gzip", async () => {
    const out = await extractSnapshot(
      gzip(concat([tarball([dir(), file("a.py")]), new TextEncoder().encode("TAIL-DATA")])),
      id,
    );
    expect(out).toMatchObject({ status: "refused", reason: "corrupt-archive" });
  });

  it("bounds the skipped-entry detail while counting every entry", async () => {
    const entries = [dir()];
    for (let i = 0; i < 20_000; i++)
      entries.push(entry({ name: `${ROOT}/${"p".repeat(40)}/${i}.bin`, type: "2", linkname: "x" }));
    const out = await extractSnapshot(archive(...entries), id);
    expect(out.status).toBe("complete");
    expect(out.coverage.ignoredByReason).toEqual({ symlink: 20_000 });
    expect(out.coverage.skipped).toHaveLength(200);
    expect(out.coverage.skippedTruncated).toBe(true);
  }, 60_000);

  it.each([
    ["bidi override (RLO)", "a\u202Eb.py"],
    ["bidi embedding (LRE)", "a\u202Ab.py"],
    ["bidi isolate", "a\u2066b.py"],
    ["bidi isolate pop", "a\u2069b.py"],
    ["C1 control", "a\u0085b.py"],
  ])("refuses a %s in a name, whatever the extension", async (_n, name) => {
    for (const n of [name, name.replace(".py", ".md"), `dir/${name}`])
      expect(await extractSnapshot(archive(dir(), file(n), file("ok.py")), id)).toMatchObject({
        status: "refused",
        reason: "bad-path",
      });
  });

  it("an RLO anywhere refuses, even in a directory name above a non-allowlisted file", async () => {
    const out = await extractSnapshot(archive(dir(), file("d\u202Ex/readme.md"), file("ok.py")), id);
    expect(out).toMatchObject({ status: "refused", reason: "bad-path" });
  });

  it("keeps ordinary non-source names with format characters: Persian ZWNJ doc, emoji ZWJ asset, BOM README stay complete", async () => {
    const out = await extractSnapshot(
      archive(
        dir(),
        file("docs/\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645.md"),
        file("docs/\u{1F468}\u200D\u{1F469}.png"),
        file("\uFEFFREADME.md"),
        file("ok.py"),
      ),
      id,
    );
    expect(out.status).toBe("complete");
    if (out.status !== "complete") return;
    expect([...out.files.keys()]).toEqual(["ok.py"]);
    expect(out.coverage.ignoredByReason).toEqual({ "hidden-char": 3 });
    expect(out.coverage.droppedByReason).toEqual({});
  });

  it.each([
    ["ZWNJ", "a\u200Cb.py"],
    ["ZWJ", "a\u200Db.ts"],
    ["zero-width space", "a\u200Bb.js"],
    ["word joiner", "a\u2060b.py"],
    ["BOM", "a\uFEFFb.py"],
    ["soft hyphen", "a\u00adb.py"],
    ["Arabic letter mark", "a\u061cb.py"],
    ["Mongolian vowel separator", "a\u180eb.py"],
    ["LRM", "a\u200eb.py"],
  ])("drops a source file with %s and reports partial", async (_n, name) => {
    const out = await extractSnapshot(archive(dir(), file(name), file("ok.py")), id);
    expect(out.status).toBe("partial");
    if (out.status !== "partial") return;
    expect([...out.files.keys()]).toEqual(["ok.py"]);
    expect(out.coverage.droppedByReason).toEqual({ "hidden-char": 1 });
  });

  it("refuses a regular file whose name ends in a slash", async () => {
    const out = await extractSnapshot(archive(dir(), entry({ name: `${ROOT}/a.ts/`, body: "1" })), id);
    expect(out).toMatchObject({ status: "refused", reason: "bad-path" });
  });

  it("excludes .git/ and node_modules/ subtrees (counted, not partial) so planted configs never reach the indexers", async () => {
    const out = await extractSnapshot(
      repoTarball(ROOT, {
        "a.ts": "1",
        "tsconfig.json": "{}",
        ".git/tsconfig.json": "{}",
        "x/.git/hooks/h.js": "1",
        "node_modules/p/package.json": "{}",
        "node_modules/p/index.js": "1",
        "src/node_modules_like/ok.ts": "1",
      }),
      id,
    );
    expect(out.status).toBe("complete");
    if (out.status !== "complete") return;
    expect([...out.files.keys()]).toEqual(["a.ts", "src/node_modules_like/ok.ts", "tsconfig.json"]);
    expect(out.coverage.ignoredByReason).toEqual({ "excluded-dir": 4 });
  });
});
