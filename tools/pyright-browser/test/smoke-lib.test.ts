import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assembleResults,
  buildQueries,
  buildReferenceQueries,
  EXPECTED_PROBES,
  EXPECTED_PROBES_HOSTED,
  failedProbes,
  type LabelSymbol,
  labelColumn,
  type ProbeName,
  parseSmokeArgs,
  planContainment,
  planHostedContainment,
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

describe("references in the scorer results", () => {
  it("starts one find-usages query per symbol at its definition site", () => {
    const q = buildReferenceQueries(
      [sym(), sym({ id: "t", def: { file: "py/a.py", line: 2, token: "Api", nth: 0 } })],
      files,
    );
    expect(q.map((x) => `${x.id}:${x.at.file}:${x.at.line}:${x.col}`)).toEqual(["s:py/a.py:1:0", "t:py/a.py:2:14"]);
  });
  it("passes a symbol's references through, null for a symbol without an answer", () => {
    const r = assembleResults([sym(), sym({ id: "t" })], files, {}, { s: ["py/a.py:1:17"] });
    expect(r.s?.references).toEqual(["py/a.py:1:17"]);
    expect(r.t?.references).toBeNull();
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
    expect(planContainment("darwin", true)).toEqual({ mode: "sandbox" });
  });
  it("fails closed without a network sandbox and offers no override", () => {
    expect(() => planContainment("linux", false)).toThrow(/refusing to run/);
    expect(() => planContainment("darwin", false)).toThrow(/refusing to run/);
    expect(() => planContainment("linux", true)).toThrow(/refusing to run/);
  });
});

describe("failedProbes", () => {
  const good = Object.fromEntries(Object.entries(EXPECTED_PROBES).map(([k, v]) => [k, v.expect])) as Record<
    ProbeName,
    string
  >;
  it("is empty when every probe printed the expected output", () => {
    expect(failedProbes(good)).toEqual([]);
  });
  it("reports a probe that did not bite (for example a connect that succeeded)", () => {
    expect(failedProbes({ ...good, tcpConnect: "CONNECTED" })).toEqual([
      'tcpConnect: expected code=EPERM, got "CONNECTED"',
    ]);
    expect(failedProbes({ ...good, writeOutsideTemp: "NO ERROR" })).toHaveLength(1);
  });
  it("treats a missing probe as failed", () => {
    const { readHomeFile: _omit, ...rest } = good;
    expect(failedProbes(rest)).toEqual(["readHomeFile: expected code=EPERM, got nothing"]);
  });
  it("requires the sandbox probes as well as the permission probes (nothing is skippable)", () => {
    expect(
      failedProbes({ permissionReadOutside: good.permissionReadOutside, permissionSpawn: good.permissionSpawn }),
    ).toHaveLength(5);
    expect(failedProbes({ ...good, permissionReadOutside: "READ OK" })).toHaveLength(1);
  });
});

describe("readJsonCapped", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "smoke-cap-")), "r.json");
  it("parses a file within the cap and refuses one over it before reading", () => {
    fs.writeFileSync(f, '{"a":1}');
    expect(readJsonCapped(f, 100)).toEqual({ a: 1 });
    expect(() => readJsonCapped(f, 3)).toThrow(/over the 3 byte cap/);
  });
  describe("a file written by an untrusted process", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-evil-"));
    const SECRET = "TOPSECRET-do-not-leak";
    const secret = path.join(dir, "secret.json");
    fs.writeFileSync(secret, JSON.stringify({ leak: SECRET }));
    const messageOf = (fn: () => unknown): string => {
      try {
        fn();
      } catch (e) {
        return (e as Error).message;
      }
      return "NO THROW";
    };
    it("rejects a symlink and never reveals the content of its target", () => {
      const link = path.join(dir, "link.json");
      fs.symlinkSync(secret, link);
      const m = messageOf(() => readJsonCapped(link, 1000));
      expect(m).toMatch(/cannot be opened safely/);
      expect(m).not.toContain(SECRET);
    });
    it("rejects a second hard link to a file (including to a file the parent owns)", () => {
      const hard = path.join(dir, "hard.json");
      fs.linkSync(secret, hard);
      expect(messageOf(() => readJsonCapped(hard, 1000))).toMatch(/single-link/);
    });
    it("rejects a directory, and a file owned by an unexpected uid", () => {
      expect(messageOf(() => readJsonCapped(dir, 1000))).toMatch(/not a plain|cannot be opened/);
      const mine = path.join(dir, "mine.json");
      fs.writeFileSync(mine, "{}");
      expect(messageOf(() => readJsonCapped(mine, 1000, 65534))).toMatch(/not owned/);
    });
    it("does not echo malformed content in the parse error", () => {
      const bad = path.join(dir, "bad.json");
      fs.writeFileSync(bad, `{"x": ${SECRET}`);
      const m = messageOf(() => readJsonCapped(bad, 1000));
      expect(m).toMatch(/not valid JSON/);
      expect(m).not.toContain(SECRET);
    });
  });
});

describe("parseSmokeArgs", () => {
  it("accepts the known value options", () => {
    expect(parseSmokeArgs(["--bundle", "b", "--out", "o"])).toEqual(
      new Map([
        ["--bundle", "b"],
        ["--out", "o"],
      ]),
    );
  });
  it("rejects unknown options, stray tokens, missing and repeated values", () => {
    expect(() => parseSmokeArgs(["--unsafe-no-net-sandbox"])).toThrow(/unknown argument/);
    expect(() => parseSmokeArgs(["--bundle", "b", "--unsafe-no-net-sandbox"])).toThrow(/unknown argument/);
    expect(() => parseSmokeArgs(["stray"])).toThrow(/unknown argument/);
    expect(() => parseSmokeArgs(["--bundle"])).toThrow(/needs a value/);
    expect(() => parseSmokeArgs(["--bundle", "--out"])).toThrow(/needs a value/);
    expect(() => parseSmokeArgs(["--bundle", "a", "--bundle", "b"])).toThrow(/given twice/);
  });
});

describe("fail-closed source shape (no override)", () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const read = (f: string): string => fs.readFileSync(path.join(here, "../src", f), "utf8");
  it("has no unsafe flag, parameter or containment mode in the harness", () => {
    for (const f of ["node-smoke.ts", "smoke-lib.ts"]) {
      const code = read(f)
        .split("\n")
        .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/**"))
        .join("\n");
      expect(code, f).not.toMatch(/unsafe/i);
    }
    expect(planContainment.length).toBe(2);
  });
  it("parses argv only through the strict parser", () => {
    expect(read("node-smoke.ts")).not.toMatch(/argv\.(includes|indexOf)/);
  });
});

describe("planHostedContainment (CI-only mode)", () => {
  const ci = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", CI: "true" };
  it("is selected on linux on a GitHub-hosted runner with the tools present", () => {
    expect(planHostedContainment("linux", ci, true)).toEqual({ mode: "hosted-linux-ci" });
  });
  it("can never be selected on a developer Mac, even with CI variables forged", () => {
    expect(() => planHostedContainment("darwin", {}, true)).toThrow(/refusing hosted-linux-ci/);
    expect(() => planHostedContainment("darwin", ci, true)).toThrow(/refusing hosted-linux-ci/);
    expect(() => planHostedContainment("win32", ci, true)).toThrow(/refusing hosted-linux-ci/);
  });
  it("refuses linux outside a hosted runner, on a self-hosted runner, and without the tools", () => {
    expect(() => planHostedContainment("linux", {}, true)).toThrow(/refusing hosted-linux-ci/);
    expect(() => planHostedContainment("linux", { ...ci, RUNNER_ENVIRONMENT: "self-hosted" }, true)).toThrow(
      /refusing/,
    );
    expect(() => planHostedContainment("linux", { ...ci, GITHUB_ACTIONS: "false" }, true)).toThrow(/refusing/);
    expect(() => planHostedContainment("linux", { ...ci, CI: undefined }, true)).toThrow(/refusing/);
    expect(() => planHostedContainment("linux", ci, false)).toThrow(/refusing/);
  });
  it("leaves the fail-closed default untouched: planContainment still refuses linux", () => {
    expect(() => planContainment("linux", true)).toThrow(/refusing to run/);
  });
});

describe("hosted probe expectations", () => {
  const good = Object.fromEntries(Object.entries(EXPECTED_PROBES_HOSTED).map(([k, v]) => [k, v.expect]));
  it("passes when every denial and every control printed the expected output", () => {
    expect(failedProbes(good, EXPECTED_PROBES_HOSTED)).toEqual([]);
  });
  it("fails a connect that succeeded, a control that was denied, and a missing probe", () => {
    expect(failedProbes({ ...good, tcpConnect: "CONNECTED" }, EXPECTED_PROBES_HOSTED)).toHaveLength(1);
    expect(failedProbes({ ...good, tcpControl: "code=ENETUNREACH" }, EXPECTED_PROBES_HOSTED)).toHaveLength(1);
    const { unixSocketConnect: _omit, ...rest } = good;
    expect(failedProbes(rest, EXPECTED_PROBES_HOSTED)).toHaveLength(1);
  });
  it("has a control for every network and home-read denial", () => {
    for (const k of ["tcp", "unixSocket", "readHome"])
      expect(Object.keys(EXPECTED_PROBES_HOSTED)).toContain(`${k}Control`);
  });
});

describe("hosted options", () => {
  it("accepts the containment and expected-hash options and nothing else new", () => {
    const m = parseSmokeArgs([
      "--containment",
      "hosted-linux-ci",
      "--expect-engine-sha256",
      "a",
      "--expect-stdlib-sha256",
      "b",
    ]);
    expect(m.get("--containment")).toBe("hosted-linux-ci");
    expect(() => parseSmokeArgs(["--allow-net"])).toThrow(/unknown argument/);
  });
});
