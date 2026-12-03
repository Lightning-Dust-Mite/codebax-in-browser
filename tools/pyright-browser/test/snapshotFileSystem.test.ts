import { describe, expect, it } from "vitest";
import { SnapshotFileSystem, type UriLike } from "../overlay/snapshotFileSystem.ts";

const u = (p: string, scheme = "file"): UriLike & { p: string } => ({ p, scheme, getPath: () => p });
const fsOf = () =>
  new SnapshotFileSystem(
    new Map([
      ["a.py", "x = 1\n"],
      ["pkg/__init__.py", ""],
      ["pkg/mod.py", "é = 2\n"],
    ]),
    new Map([
      ["VERSIONS", "builtins: 3.0-\n"],
      ["builtins.pyi", "class int: ...\n"],
      ["os/__init__.pyi", "import sys\n"],
    ]),
    u,
  );

describe("SnapshotFileSystem reads", () => {
  const fs = fsOf();
  it("serves snapshot files under /repo and stdlib stubs under /typeshed/stdlib", () => {
    expect(fs.readFileSync(u("/repo/a.py"), "utf8")).toBe("x = 1\n");
    expect(fs.readFileSync(u("/repo/pkg/mod.py"), "utf8")).toBe("é = 2\n");
    expect(fs.readFileSync(u("/typeshed/stdlib/os/__init__.pyi"), "utf8")).toBe("import sys\n");
    expect(fs.readFileSync(u("/typeshed/stdlib/VERSIONS"), "utf8")).toBe("builtins: 3.0-\n");
  });
  it("returns bytes without an encoding and honours ranges and async reads", async () => {
    expect(fs.readFileSync(u("/repo/pkg/mod.py")).equals(Buffer.from("é = 2\n"))).toBe(true);
    expect(fs.readFileRangeSync(u("/repo/a.py"), 4, 1).toString()).toBe("1");
    expect(await fs.readFileText(u("/repo/a.py"))).toBe("x = 1\n");
    expect((await fs.readFile(u("/repo/a.py"))).length).toBe(6);
    await expect(fs.readFile(u("/repo/missing.py"))).rejects.toThrow();
  });
  it("stats files and directories and lists sorted entries with file or directory kinds", () => {
    expect(fs.statSync(u("/repo/pkg/mod.py"))).toMatchObject({ size: 7, isFile: expect.any(Function) });
    expect(fs.statSync(u("/repo/pkg/mod.py")).isFile()).toBe(true);
    expect(fs.statSync(u("/repo/pkg")).isDirectory()).toBe(true);
    expect(fs.readdirSync(u("/repo"))).toEqual(["a.py", "pkg"]);
    expect(fs.readdirEntriesSync(u("/repo")).map((e) => [e.name, e.isFile(), e.isDirectory()])).toEqual([
      ["a.py", true, false],
      ["pkg", false, true],
    ]);
    expect(fs.readdirSync(u("/"))).toEqual(["repo", "typeshed"]);
    expect(fs.readdirSync(u("/typeshed"))).toEqual(["stdlib"]);
  });
  it("is the identity for paths and reports no mapping, zip or watcher activity", () => {
    const x = u("/repo/a.py");
    expect(fs.realpathSync(x)).toBe(x);
    expect(fs.realCasePath(x)).toBe(x);
    expect(fs.getOriginalUri(x)).toBe(x);
    expect(fs.getMappedUri(x)).toBe(x);
    expect(fs.isMappedUri()).toBe(false);
    expect(fs.isInZip()).toBe(false);
    expect(fs.getModulePath().p).toBe("/");
    expect(() => fs.createFileSystemWatcher().close()).not.toThrow();
  });
});

describe("SnapshotFileSystem root confinement", () => {
  const fs = fsOf();
  it.each([
    "/etc/passwd",
    "/repo/missing.py",
    "/repo/../etc/passwd",
    "/repo/pkg/../a.py",
    "/typeshed/stubs/requests/__init__.pyi",
    "/typeshed-fallback/stdlib/builtins.pyi",
    "/typeshed/stdlib/missing.pyi",
    "/opt/py/lib/site.py",
    "repo/a.py",
    "/REPO/a.py",
    "",
  ])("reports %j as not existing", (p) => {
    expect(fs.existsSync(u(p))).toBe(false);
    expect(() => fs.readFileSync(u(p), "utf8")).toThrow();
    expect(() => fs.statSync(u(p))).toThrow();
    expect(fs.readdirSync(u(p))).toEqual([]);
  });
  it("serves only file: URIs, so a path under another scheme does not reach the snapshot", () => {
    expect(fs.existsSync(u("/repo/a.py", "https"))).toBe(false);
    expect(fs.existsSync(u("/repo", "vscode-vfs"))).toBe(false);
    expect(() => fs.readFileSync(u("/repo/a.py", "untitled"), "utf8")).toThrow(/untitled:/);
    expect(fs.readdirSync(u("/repo", "https"))).toEqual([]);
  });
  it("does not serve keys that would climb out of the root", () => {
    const evil = new SnapshotFileSystem(
      new Map([
        ["../x.py", "boom"],
        ["a/../../y.py", "boom"],
      ]),
      new Map(),
      u,
    );
    expect(evil.existsSync(u("/x.py"))).toBe(false);
    expect(evil.existsSync(u("/y.py"))).toBe(false);
    expect(evil.existsSync(u("/repo/../x.py"))).toBe(false);
    expect(evil.readdirSync(u("/repo"))).toEqual([]);
  });
  it("lists only the snapshot roots, even when the snapshot is empty", () => {
    const empty = new SnapshotFileSystem(new Map(), new Map(), u);
    expect(empty.existsSync(u("/repo"))).toBe(true);
    expect(empty.existsSync(u("/typeshed/stdlib"))).toBe(true);
    expect(empty.readdirSync(u("/repo"))).toEqual([]);
  });
});

describe("SnapshotFileSystem is read-only", () => {
  const fs = fsOf();
  it.each([
    "chdir",
    "mkdirSync",
    "writeFileSync",
    "unlinkSync",
    "rmdirSync",
    "copyFileSync",
    "createReadStream",
    "createWriteStream",
    "mapDirectory",
  ] as const)("%s throws and changes nothing", (method) => {
    expect(() => (fs[method] as () => unknown)()).toThrow(/not allowed/);
    expect(fs.readFileSync(u("/repo/a.py"), "utf8")).toBe("x = 1\n");
    expect(fs.readdirSync(u("/repo"))).toEqual(["a.py", "pkg"]);
  });
});
