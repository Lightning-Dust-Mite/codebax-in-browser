import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseBuildArgs } from "../src/args.ts";

const outRoot = path.join(os.tmpdir(), "pb-out-root", "out");

describe("parseBuildArgs", () => {
  it("accepts defaults and paths under the out root or tmp", () => {
    expect(parseBuildArgs(["--run"], outRoot)).toMatchObject({ run: true, audit: false, scratch: undefined });
    const a = parseBuildArgs(
      ["--run", "--audit", "--out", path.join(outRoot, "x"), "--scratch", path.join(os.tmpdir(), "pb-s-new")],
      outRoot,
    );
    expect(a.audit).toBe(true);
    expect(a.out.endsWith(path.join("out", "x"))).toBe(true);
  });
  it("takes --overlay as a flag, off by default", () => {
    expect(parseBuildArgs(["--run"], outRoot).overlay).toBe(false);
    expect(parseBuildArgs(["--run", "--overlay"], outRoot).overlay).toBe(true);
    expect(() => parseBuildArgs(["--run", "--overlay", "somewhere"], outRoot)).toThrow();
  });
  it.each([
    [["--out", "/etc"]],
    [["--out", os.homedir()]],
    [["--out", path.join(outRoot, "..", "elsewhere")]],
    [["--out", "--audit"]],
    [["--out"]],
    [["--scratch", "--run"]],
    [["--scratch", os.homedir()]],
    [["--scratch", os.tmpdir()]],
    [["--scratch", "/"]],
    [["--scratch", path.resolve(import.meta.dirname, "../../..")]],
    [["--bogus"]],
  ])("rejects %j", (argv) => {
    expect(() => parseBuildArgs(["--run", ...argv], outRoot)).toThrow();
  });
});

describe("parseBuildArgs --scratch against a real out root", () => {
  // outRoot above lives under tmp, where the tmp clause would accept it; an out root outside tmp isolates the out-root clause.
  const realOut = path.resolve(import.meta.dirname, "../out");
  it("refuses the out root itself but accepts a new directory under it", () => {
    expect(() => parseBuildArgs(["--run", "--scratch", realOut], realOut)).toThrow();
    expect(parseBuildArgs(["--run", "--scratch", path.join(realOut, "pb-s-new")], realOut).scratch).toBe(
      path.join(realOut, "pb-s-new"),
    );
  });
});

describe("build.ts CLI argument validation (never reaches the build)", () => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "build.ts");
  const run = (...a: string[]) => spawnSync(process.execPath, [script, ...a], { encoding: "utf8", timeout: 20_000 });
  it.each([
    [[]],
    [["--run", "--out", "/etc"]],
    [["--run", "--out", "--audit"]],
    [["--run", "--scratch", "/"]],
    [["--run", "--nope"]],
  ])("exits 2 for %j", (argv) => {
    const r = run(...argv);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
  });
});
