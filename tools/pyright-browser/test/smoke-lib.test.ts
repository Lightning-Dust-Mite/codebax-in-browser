import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assembleResults,
  buildQueries,
  EXPECTED_PROBES,
  failedProbes,
  type LabelSymbol,
  labelColumn,
  type ProbeName,
  planContainment,
  prepareOutDir,
  readJsonCapped,
} from "../src/smoke-lib.ts";

const files = { "py/a.py": "x = _Api + Api + Api\nfrom m import Api as _Api\n" };
const sym = (over: Partial<LabelSymbol> = {}): LabelSymbol => ({
  id: "s",
  def: { file: "py/a.py", line: 1, token: "x", nth: 0 },
  refs: [{ file: "py/a.py", line: 1, token: "Api", nth: 1 }],
  ...over,
});

describe("labelColumn", () => {
  it("finds whole-word occurrences and picks the nth duplicate on the line", () => {
    expect(labelColumn(files, { file: "py/a.py", line: 1, token: "Api", nth: 0 })).toBe(11);
    expect(labelColumn(files, { file: "py/a.py", line: 1, token: "Api", nth: 1 })).toBe(17);
  });
  it("does not match a longer identifier containing the token", () => {
    expect(labelColumn(files, { file: "py/a.py", line: 1, token: "_Api", nth: 0 })).toBe(4);
    expect(() => labelColumn(files, { file: "py/a.py", line: 1, token: "_Api", nth: 1 })).toThrow(/does not resolve/);
  });
  it("throws for a missing file or line", () => {
    expect(() => labelColumn(files, { file: "py/none.py", line: 1, token: "x", nth: 0 })).toThrow();
    expect(() => labelColumn(files, { file: "py/a.py", line: 9, token: "x", nth: 0 })).toThrow();
  });
});

describe("buildQueries and assembleResults", () => {
  it("emits one query per distinct position, including the definition and alias references", () => {
    const dup = sym({
      refs: [{ file: "py/a.py", line: 1, token: "x", nth: 0 }],
      alias_refs: [{ file: "py/a.py", line: 2, token: "_Api", nth: 0 }],
    });
    const q = buildQueries([dup, sym({ id: "t" })], files);
    expect(q.map((x) => `${x.at.file}:${x.at.line}:${x.col}`)).toEqual(["py/a.py:1:0", "py/a.py:2:21", "py/a.py:1:17"]);
  });
  it("assembles score.py results with null for unanswered positions and no references", () => {
    const r = assembleResults([sym()], files, { "py/a.py:1:0": "py/a.py:1:0" });
    expect(r).toEqual({ s: { definitions: { "py/a.py:1:0": "py/a.py:1:0", "py/a.py:1:17": null }, references: null } });
  });
});

describe("prepareOutDir", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-lib-"));
  const repo = path.join(base, "repo");
  fs.mkdirSync(repo);
  it("creates a new directory outside the repository and returns its real path", () => {
    const out = path.join(base, "out-new");
    expect(prepareOutDir(out, repo)).toBe(fs.realpathSync(out));
  });
  it("refuses a non-empty directory and a directory inside the repository", () => {
    const full = path.join(base, "full");
    fs.mkdirSync(full);
    fs.writeFileSync(path.join(full, "f"), "x");
    expect(() => prepareOutDir(full, repo)).toThrow(/new or empty/);
    expect(() => prepareOutDir(path.join(repo, "sub"), repo)).toThrow(/outside the repository/);
    expect(fs.existsSync(path.join(repo, "sub"))).toBe(false);
  });
});

describe("planContainment", () => {
  it("uses the sandbox on darwin when sandbox-exec exists", () => {
    expect(planContainment("darwin", true, false)).toEqual({ mode: "sandbox" });
  });
  it("fails closed without a network sandbox unless the unsafe flag is passed", () => {
    expect(() => planContainment("linux", false, false)).toThrow(/refusing to run/);
    expect(() => planContainment("darwin", false, false)).toThrow(/refusing to run/);
    expect(planContainment("linux", false, true)).toEqual({ mode: "unsafe-no-net-sandbox" });
  });
});

describe("failedProbes", () => {
  const good = Object.fromEntries(Object.entries(EXPECTED_PROBES).map(([k, v]) => [k, v.expect])) as Record<
    ProbeName,
    string
  >;
  it("is empty when every probe printed the expected output", () => {
    expect(failedProbes(good, "sandbox")).toEqual([]);
  });
  it("reports a probe that did not bite (for example a connect that succeeded)", () => {
    expect(failedProbes({ ...good, tcpConnect: "CONNECTED" }, "sandbox")).toEqual([
      'tcpConnect: expected code=EPERM, got "CONNECTED"',
    ]);
    expect(failedProbes({ ...good, writeOutsideTemp: "NO ERROR" }, "sandbox")).toHaveLength(1);
  });
  it("treats a missing probe as failed", () => {
    const { readHomeFile: _omit, ...rest } = good;
    expect(failedProbes(rest, "sandbox")).toEqual(["readHomeFile: expected code=EPERM, got nothing"]);
  });
  it("skips only the sandbox probes in unsafe mode but still requires the permission probes", () => {
    expect(
      failedProbes(
        { permissionReadOutside: good.permissionReadOutside, permissionSpawn: good.permissionSpawn },
        "unsafe-no-net-sandbox",
      ),
    ).toEqual([]);
    expect(
      failedProbes(
        { permissionReadOutside: "READ OK", permissionSpawn: good.permissionSpawn },
        "unsafe-no-net-sandbox",
      ),
    ).toHaveLength(1);
  });
});

describe("readJsonCapped", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "smoke-cap-")), "r.json");
  it("parses a file within the cap and refuses one over it before reading", () => {
    fs.writeFileSync(f, '{"a":1}');
    expect(readJsonCapped(f, 100)).toEqual({ a: 1 });
    expect(() => readJsonCapped(f, 3)).toThrow(/over the 3 byte cap/);
  });
});
