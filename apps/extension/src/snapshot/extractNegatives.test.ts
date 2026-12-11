import { describe, expect, it } from "vitest";
import { concat, entry, gnuLongName, gzip, pax, tarball } from "../../tests/support/tarWriter";
import { extractSnapshot } from "./extract";
import { makeSnapshotIdentity, type SnapshotIdentity } from "./identity";

// CIB-26 negative matrix, rows the existing fixtures do not pin. Synthetic in-memory archives only: nothing is written to
// disk, nothing is executed, and every path is a map key.

const SHA = "0123456789abcdef0123456789abcdef01234567";
const ROOT = `repo-${SHA}`;
const id = makeSnapshotIdentity({ repoId: 42, sha: SHA, owner: "octo", repo: "repo" }) as SnapshotIdentity;
const dir = (): Uint8Array => entry({ name: `${ROOT}/`, type: "5" });
const file = (path: string, body = "x = 1\n"): Uint8Array => entry({ name: `${ROOT}/${path}`, body });
type Out = Awaited<ReturnType<typeof extractSnapshot>>;
/** The kept files of a complete or partial result; any other outcome fails the test. */
function kept(out: Out): {
  files: Map<string, Uint8Array>;
  coverage: (Out & { status: "complete" | "partial" })["coverage"];
} {
  if (out.status !== "complete" && out.status !== "partial") throw new Error(`unexpected ${out.status}`);
  return out;
}
const archive = (...entries: Uint8Array[]): Uint8Array => gzip(tarball(entries));

describe("extractSnapshot: entry types that are never regular files", () => {
  it.each([
    ["block device", "4"],
    ["GNU dump directory", "D"],
    ["GNU multi-volume", "M"],
    ["GNU volume label", "V"],
    ["GNU sparse", "S"],
    ["unknown typeflag", "Z"],
    ["digit typeflag 9", "9"],
  ])("drops a %s that carries a source name and a body, and keeps the stream in sync", async (_n, type) => {
    const out = await extractSnapshot(
      archive(dir(), entry({ name: `${ROOT}/dev.py`, type, body: "smuggled = 1\n" }), file("ok.py")),
      id,
    );
    expect(["complete", "partial"]).toContain(out.status);
    const r = kept(out);
    expect([...r.files.keys()]).toEqual(["ok.py"]);
    expect(r.coverage.skipped).toEqual([{ path: "dev.py", reason: "special-file" }]);
  });

  it("drops a hardlink and a device that carry a body, without keeping the body", async () => {
    const out = await extractSnapshot(
      archive(
        dir(),
        entry({ name: `${ROOT}/h.py`, type: "1", linkname: `${ROOT}/ok.py`, body: "evil = 1\n" }),
        entry({ name: `${ROOT}/c.py`, type: "3", body: "evil = 2\n" }),
        file("ok.py"),
      ),
      id,
    );
    const r = kept(out);
    expect([...r.files.keys()]).toEqual(["ok.py"]);
    for (const text of r.files.values()) expect(new TextDecoder().decode(text)).not.toContain("evil");
  });
});

describe("extractSnapshot: links used as a stepping stone", () => {
  it("never resolves a path through an earlier symlink or hardlink: kept keys are the literal, safe names", async () => {
    const out = await extractSnapshot(
      archive(
        dir(),
        entry({ name: `${ROOT}/link`, type: "2", linkname: "/etc" }),
        entry({ name: `${ROOT}/hard`, type: "1", linkname: "../../outside" }),
        file("link/passwd.py", "through = 1\n"),
        file("hard/x.py"),
        file("ok.py"),
      ),
      id,
    );
    const r = kept(out);
    for (const key of r.files.keys()) {
      expect(key.startsWith("/")).toBe(false);
      expect(key.split("/")).not.toContain("..");
      expect(key).not.toContain("\\");
    }
    expect(r.coverage.skipped.map((s) => s.reason)).toEqual(expect.arrayContaining(["symlink", "hardlink"]));
  });

  it("a wrapper entry that is a symlink or hardlink is reported as skipped and never followed; a regular-file wrapper is refused", async () => {
    for (const [first, reason] of [
      [entry({ name: ROOT, type: "2", linkname: "/" }), "symlink"],
      [entry({ name: ROOT, type: "1", linkname: "x" }), "hardlink"],
    ] as const) {
      const out = await extractSnapshot(archive(first, file("a.py")), id);
      const r = kept(out);
      expect([...r.files.keys()]).toEqual(["a.py"]);
      expect(r.coverage.skipped).toEqual([{ path: ROOT, reason }]);
    }
    const regular = await extractSnapshot(archive(entry({ name: ROOT, body: "not a directory" }), file("a.py")), id);
    expect(regular).toMatchObject({ status: "refused", reason: "bad-path" });
  });
});

describe("extractSnapshot: names that differ only in case, below the wrapper", () => {
  it.each([
    ["mixed case first", "Src/a.py", "src/a.py"],
    ["lower case first", "src/a.py", "Src/a.py"],
  ])(
    "keeps the first of two paths whose DIRECTORY differs only by case (%s) and reports the second",
    async (_n, first, second) => {
      const out = await extractSnapshot(archive(dir(), file(first, "1\n"), file(second, "2\n")), id);
      expect(out.status).toBe("partial");
      const r = kept(out);
      expect([...r.files.keys()]).toEqual([first]);
      expect(r.coverage.droppedByReason).toMatchObject({ "case-collision": 1 });
    },
  );
});

describe("extractSnapshot: PAX and GNU metadata", () => {
  it("a pax linkpath or mtime record does not turn a regular file into anything else", async () => {
    const out = await extractSnapshot(archive(dir(), pax({ linkpath: "/etc/passwd", mtime: "1.5" }), file("a.py")), id);
    const r = kept(out);
    expect([...r.files.keys()]).toEqual(["a.py"]);
  });

  it("two GNU long-name records in a row apply only the last one to the next entry, never to a later one", async () => {
    const out = await extractSnapshot(
      archive(
        dir(),
        gnuLongName(`${ROOT}/first.py`),
        gnuLongName(`${ROOT}/second.py`),
        entry({ name: "short", body: "1" }),
        file("c.py"),
      ),
      id,
    );
    const r = kept(out);
    expect([...r.files.keys()]).not.toContain("first.py");
    expect([...r.files.keys()]).toContain("c.py");
  });

  it("a GNU long-name record at the end of the archive names nothing: no phantom file is kept", async () => {
    const out = await extractSnapshot(archive(dir(), file("a.py"), gnuLongName(`${ROOT}/dangling.py`)), id);
    const r = kept(out);
    expect([...r.files.keys()]).toEqual(["a.py"]);
  });

  it("a pax path with an absolute name replaces the ustar name and is refused", async () => {
    const out = await extractSnapshot(archive(dir(), pax({ path: "/abs/evil.py" }), file("a.py")), id);
    expect(out).toMatchObject({ status: "refused" });
  });
});

describe("extractSnapshot: header size fields", () => {
  /** An entry whose size field holds raw bytes and whose checksum is recomputed VALID, so only the size can reject it. */
  function withSizeField(field: number[]): Uint8Array {
    const h = new Uint8Array(entry({ name: `${ROOT}/a.py`, body: "1" }).subarray(0, 512));
    h.fill(0, 124, 136);
    h.set(field, 124);
    h.fill(0x20, 148, 156);
    let sum = 0;
    for (const b of h) sum += b;
    h.set(new TextEncoder().encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
    return h;
  }
  const text = (t: string): number[] => [...new TextEncoder().encode(t)];

  it("control: a valid checksum with an ordinary size field is read", async () => {
    const out = await extractSnapshot(
      gzip(
        concat([
          dir(),
          withSizeField(text("00000000001\0")),
          new Uint8Array([0x31, ...new Uint8Array(511)]),
          file("ok.py"),
          new Uint8Array(1024),
        ]),
      ),
      id,
    );
    expect(kept(out).files.has("a.py")).toBe(true);
  });

  it.each([
    ["a non-octal digit run", text("99999999999\0")],
    ["letters", text("zzzzzzzzzzz\0")],
    ["a negative base-256 size", [0xc0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]],
    ["a base-256 size beyond a safe integer", [0x80, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]],
  ])("refuses %s as corrupt-archive although the checksum is valid", async (_n, field) => {
    const out = await extractSnapshot(gzip(concat([dir(), withSizeField(field), new Uint8Array(1024)])), id);
    expect(out).toMatchObject({ status: "refused", reason: "corrupt-archive" });
  });
});

describe("extractSnapshot: gzip container negatives", () => {
  it.each([
    ["empty input", new Uint8Array(0)],
    ["a single byte", new Uint8Array([0x1f])],
    ["only the gzip magic", new Uint8Array([0x1f, 0x8b])],
    ["a header with no body", new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3])],
    [
      "a header declaring FEXTRA longer than the input",
      new Uint8Array([0x1f, 0x8b, 8, 4, 0, 0, 0, 0, 0, 3, 0xff, 0xff, 1]),
    ],
    ["an unknown compression method", new Uint8Array([0x1f, 0x8b, 7, 0, 0, 0, 0, 0, 0, 3, 3, 0])],
    [
      "a stored block with a bad length complement",
      new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3, 1, 5, 0, 0, 0, 1, 2, 3, 4, 5]),
    ],
  ])("refuses %s as corrupt-archive", async (_n, bytes) => {
    expect(await extractSnapshot(bytes, id)).toMatchObject({ status: "refused", reason: "corrupt-archive" });
  });
});

describe("extractSnapshot: the 1M-token line under the production line cap", () => {
  it("drops a one-million-character line as long-line with default limits and keeps its neighbours", async () => {
    const out = kept(
      await extractSnapshot(archive(dir(), file("huge.js", "x".repeat(1_000_000)), file("ok.js", "1\n")), id),
    );
    expect(out.files.has("huge.js")).toBe(false);
    expect([...out.files.keys()]).toEqual(["ok.js"]);
    expect(out.coverage.droppedByReason).toEqual({ "long-line": 1 });
  });

  it("keeps a line of exactly 100 000 bytes and drops one of 100 001", async () => {
    const out = kept(
      await extractSnapshot(
        archive(dir(), file("edge.js", "y".repeat(100_000)), file("over.js", "y".repeat(100_001))),
        id,
      ),
    );
    expect([...out.files.keys()]).toEqual(["edge.js"]);
    expect(out.coverage.droppedByReason).toEqual({ "long-line": 1 });
  });
});
