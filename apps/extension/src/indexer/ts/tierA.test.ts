// CIB-94 (S2b1): the Tier A eligibility pass of the TypeScript indexer (ADR-0016 section 6.1, S2 plan decisions 1-3 and 7).
// In a build with a partial config (package `extends`) an occurrence is served only if Tier A can establish it; every other
// occurrence is written FLAG_ABSTAIN with target 0. These tests are written first: red until the pass exists.
import { describe, expect, it, vi } from "vitest";
import {
  cellAt,
  cellsOf,
  indexBytes,
  indexFiles,
  isServed,
  libFiles,
  SMALL_LIB,
  tierABlock,
  tierAOf,
} from "../../../tests/support/tierA";
import { COMPLETE, exportEq, forms, ky, PKG, qc, traps, tsx } from "../../../tests/support/tierAFixtures";
import { snapshotOf } from "../../../tests/support/tsLibs";
import { analyze } from "./analyzerHost";

// CIB-38: these cases are deterministic CPU work (full TS builds, config-parse budgets): ~0.3-1.7 s idle, but a 5 s default is
// tripped when the whole extension suite runs in parallel under CPU load. A larger budget fixes the flake without changing any
// assertion (same 60 s convention as offscreenMain.test.ts / extract.test.ts; tierAOracle.test.ts already sets its own).
vi.setConfig({ testTimeout: 60_000 });

// ---- ky-like: `./x.js` imports, an `export *` barrel, member accesses, a missing package base --------------------------------
const D = (path: string, line: number, col: number): string => `D:${path}:${line}:${col}`;

describe("ky-like: relative `.js` imports, an `export *` barrel and member accesses", () => {
  const out = indexFiles(ky, { inputComplete: true });
  const at = (f: string, l: number, t: string, n = 0) => cellAt(out, ky, f, l, t, n);
  it("is a partial outcome that carries the Tier A verdict", () => {
    expect(out.status).toBe("partial");
    expect(tierAOf(out)).toBe(true);
    expect(out.coverage.configs[0]?.partialReasons).toEqual(["extends-not-relative:@sindresorhus/tsconfig"]);
  });
  it("serves an import resolved through an explicit `.js` hop to a unique TypeScript file", () => {
    expect(at("src/core.ts", 1, "KyError")).toBe(D("src/errors.ts", 1, 13));
    expect(at("src/core.ts", 1, "Options")).toBe(D("src/errors.ts", 4, 12));
    expect(at("src/core.ts", 4, "KyError")).toBe(D("src/errors.ts", 1, 13));
    expect(at("src/core.ts", 5, "KyError")).toBe(D("src/errors.ts", 1, 13));
  });
  it("serves a chain through a named re-export (two hops) and a renamed re-export", () => {
    expect(at("src/main.ts", 1, "KyError")).toBe(D("src/errors.ts", 1, 13));
    expect(at("src/main.ts", 4, "KyError")).toBe(D("src/errors.ts", 1, 13));
    expect(at("src/index.ts", 2, "KyError")).toBe(D("src/errors.ts", 1, 13));
    expect(at("src/index.ts", 3, "version")).toBe(D("src/errors.ts", 5, 13));
    expect(at("src/main.ts", 1, "version")).toBe(D("src/errors.ts", 5, 13));
    expect(at("src/main.ts", 5, "version")).toBe(D("src/errors.ts", 5, 13));
  });
  it("serves same-file bindings and declarations", () => {
    expect(at("src/main.ts", 2, "k")).toBe(D("src/main.ts", 2, 6));
    expect(at("src/main.ts", 3, "k")).toBe(D("src/main.ts", 2, 6));
    expect(at("src/main.ts", 4, "e")).toBe(D("src/main.ts", 4, 6));
    expect(at("src/main.ts", 7, "local")).toBe(D("src/main.ts", 7, 9));
    expect(at("src/main.ts", 10, "local")).toBe(D("src/main.ts", 7, 9));
    expect(at("src/main.ts", 8, "x")).toBe(D("src/main.ts", 7, 15));
    expect(at("src/core.ts", 2, "Ky")).toBe(D("src/core.ts", 2, 13));
  });
  it("abstains on member accesses (a)", () => {
    expect(at("src/main.ts", 3, "fail")).toBe("A");
    expect(at("src/main.ts", 6, "options")).toBe("A");
    expect(at("src/main.ts", 6, "retry")).toBe("A");
    expect(at("src/core.ts", 8, "options")).toBe("A");
    expect(at("src/core.ts", 8, "retry")).toBe("A");
    expect(at("src/main.ts", 5, "log")).toBe("A");
  });
  it("abstains when the next declaration is not in the resolved file: an `export *` hop", () => {
    expect(at("src/main.ts", 1, "Ky")).toBe("A");
    expect(at("src/main.ts", 2, "Ky")).toBe("A");
  });
  it("writes no external label and no target for an abstention: lib symbols and globals abstain too", () => {
    expect(at("src/main.ts", 5, "console")).toBe("A");
    expect(tierABlock(out)?.foldedByRule.external).toBeGreaterThan(0);
    expect(at("src/main.ts", 5, "Array")).toBe("A");
    const cells = cellsOf(out.shards);
    expect([...cells.values()].includes("X")).toBe(false);
    for (const bytes of out.shards.values()) expect(bytes.length).toBeGreaterThan(0); // cellsOf already rejected abstain-with-target
  });
  it("reports a Tier A coverage block with the served count and the rejection reasons", () => {
    const b = tierABlock(out);
    expect(b).toBeDefined();
    expect(b?.eligibleFiles).toBe(4);
    expect(b?.served).toBe([...cellsOf(out.shards).values()].filter(isServed).length);
    expect(b?.foldedByRule.member).toBeGreaterThan(0);
    expect(b?.variantsMax).toBe(11);
    expect(out.coverage.occurrences.answered).toBe(b?.served);
    expect(out.coverage.occurrences.external).toBe(0);
  });
  it("is the same project served in full once the base is resolvable (the fold is the only difference)", () => {
    const complete = indexFiles({ ...ky, "tsconfig.json": COMPLETE }, { inputComplete: true });
    expect(complete.status).toBe("complete");
    expect(cellAt(complete, ky, "src/main.ts", 1, "Ky")).toBe(D("src/core.ts", 2, 13));
    expect(cellAt(complete, ky, "src/main.ts", 3, "fail")).toBe(D("src/core.ts", 4, 2));
    expect(cellAt(complete, ky, "src/main.ts", 5, "Array")).toBe("X");
    expect(tierAOf(complete)).toBeUndefined();
    expect(tierABlock(complete)).toBeUndefined();
  });
});

// ---- query-core-like: extensionless relative imports ---------------------------------------------------------------------------
describe("query-core-like: extensionless and directory relative specifiers abstain", () => {
  const files = qc;
  const out = indexFiles(files, { inputComplete: true });
  const at = (f: string, l: number, t: string, n = 0) => cellAt(out, files, f, l, t, n);
  it("abstains on every imported name", () => {
    for (const [f, l, t] of [
      ["src/b.ts", 1, "a"],
      ["src/b.ts", 1, "fa"],
      ["src/b.ts", 2, "a"],
      ["src/b.ts", 2, "fa"],
      ["src/c.ts", 1, "d"],
      ["src/c.ts", 2, "b"],
      ["src/c.ts", 3, "d"],
      ["src/c.ts", 3, "b"],
    ] as const)
      expect(at(f, l, t), `${f}:${l} ${t}`).toBe("A");
  });
  it("still serves same-file declarations and uses", () => {
    expect(at("src/a.ts", 1, "a")).toBe(D("src/a.ts", 1, 13));
    expect(at("src/a.ts", 3, "a")).toBe(D("src/a.ts", 1, 13));
    expect(at("src/b.ts", 2, "b")).toBe(D("src/b.ts", 2, 13));
    expect(at("src/c.ts", 3, "c")).toBe(D("src/c.ts", 3, 13));
  });
  it("is still a Tier A eligible build", () => {
    expect(tierAOf(out)).toBe(true);
  });
});

// ---- sibling / suffix / case traps (ADR-0016 rule (ii): the unique-candidate rule) -----------------------------------------------
describe("sibling, suffix and case traps: only a unique candidate file is served", () => {
  const files = traps;
  const out = indexFiles(files, { inputComplete: true });
  const at = (l: number, t: string, n = 0) => cellAt(out, files, "src/m.ts", l, t, n);
  it("serves the lone candidate", () => {
    expect(at(1, "ok")).toBe(D("src/ok.ts", 1, 13));
    expect(at(8, "ok")).toBe(D("src/ok.ts", 1, 13));
  });
  it("abstains for every ambiguous or unresolvable target", () => {
    for (const [l, t] of [
      [2, "b1"],
      [3, "b2"],
      [4, "b3"],
      [5, "b4"],
      [6, "b5"],
      [7, "jsOnly"],
    ] as const) {
      expect(at(l, t), `import of ${t}`).toBe("A");
      expect(at(8, t), `use of ${t}`).toBe("A");
    }
  });
});

// ---- spec forms ----------------------------------------------------------------------------------------------------------------
describe("specifier form: exact-case .js .ts .mjs .cjs relative specifiers only", () => {
  const files = forms;
  const out = indexFiles(files, { inputComplete: true });
  const at = (f: string, l: number, t: string, n = 0) => cellAt(out, files, f, l, t, n);
  it("abstains on wrong-case extensions, extensionless and bare specifiers", () => {
    expect(at("src/main.ts", 1, "dts")).toBe("A");
    expect(at("src/main.ts", 7, "u")).toBe("A");
    expect(at("src/main.ts", 8, "u2")).toBe("A");
  });
  it("serves `..` and nested relative `.js` specifiers", () => {
    expect(at("src/up.ts", 1, "u")).toBe(D("src/up/u.ts", 1, 13));
    expect(at("src/deep/d.ts", 1, "u")).toBe(D("src/up/u.ts", 1, 13));
  });
  it("applies the stable-resolution test to `.mjs`, `.cjs`, `.ts` and `.tsx` targets (pinned by the oracle test)", () => {
    // Each of these is served only if every one of the settings resolves it to the identical file; the expectation is
    // pinned against `ts.resolveModuleName` in tierAOracle.test.ts ("explicit extensions").
    for (const [l, t] of [
      [2, "m"],
      [3, "c"],
      [4, "t"],
      [5, "x"],
    ] as const) {
      const cell = at("src/main.ts", l, t);
      expect(cell === "A" || isServed(cell), `${t}: ${cell}`).toBe(true);
    }
  });
});

// ---- export = / default / namespace ---------------------------------------------------------------------------------------------
describe("`export =` modules: default and namespace imports abstain (esModuleInterop could rebind them)", () => {
  const files = exportEq;
  const out = indexFiles(files, { inputComplete: true });
  const at = (l: number, t: string, n = 0) => cellAt(out, files, "src/use.ts", l, t, n);
  it("abstains on the default and namespace imports of an `export =` module", () => {
    expect(at(1, "foo")).toBe("A");
    expect(at(2, "ns")).toBe("A");
    expect(at(6, "foo")).toBe("A");
    expect(at(6, "ns")).toBe("A");
  });
  it("serves a named import and a real default export", () => {
    expect(at(3, "n")).toBe(D("src/named.ts", 1, 13));
    expect(at(4, "dflt")).toBe(D("src/dflt.ts", 1, 24));
    expect(at(6, "dflt")).toBe(D("src/dflt.ts", 1, 24));
  });
  it("abstains on `import x = require()`", () => {
    const f2 = { ...files, "src/req.ts": 'import legacy = require("./named.js");\nexport const r = legacy.n;\n' };
    const o = indexFiles(f2, { inputComplete: true });
    expect(cellAt(o, f2, "src/req.ts", 1, "legacy")).toBe("A");
  });
});

// ---- hop limits and local export lists ------------------------------------------------------------------------------------------
describe("alias chains", () => {
  const chain = (n: number): Record<string, string> => {
    // main imports x from r1; r_i re-exports from r_(i+1) (i < n); r_n declares x: n alias steps in all
    const f: Record<string, string> = {
      "tsconfig.json": PKG,
      "src/main.ts": 'import { x } from "./r1.js";\nexport const y = x;\n',
      [`src/r${n}.ts`]: "export const x = 1;\n",
    };
    for (let i = 1; i < n; i++) f[`src/r${i}.ts`] = `export { x } from "./r${i + 1}.js";\n`;
    return f;
  };
  it("serves a chain of 16 alias steps and abstains past 16", () => {
    const f16 = chain(16);
    const o16 = indexFiles(f16, { inputComplete: true });
    expect(cellAt(o16, f16, "src/main.ts", 2, "x")).toBe(D("src/r16.ts", 1, 13));
    const f17 = chain(17);
    const o17 = indexFiles(f17, { inputComplete: true });
    expect(cellAt(o17, f17, "src/main.ts", 2, "x")).toBe("A");
    expect(tierABlock(o17)?.foldedByRule["walk-limit"]).toBeGreaterThan(0);
  });
  it("follows a local `export { q as qq }` list in the same file", () => {
    const f = {
      "tsconfig.json": PKG,
      "src/loc.ts": "const q = 1;\nexport { q as qq };\n",
      "src/main.ts": 'import { qq } from "./loc.js";\nexport const z = qq;\n',
    };
    const o = indexFiles(f, { inputComplete: true });
    expect(cellAt(o, f, "src/main.ts", 1, "qq")).toBe(D("src/loc.ts", 1, 6));
    expect(cellAt(o, f, "src/main.ts", 2, "qq")).toBe(D("src/loc.ts", 1, 6));
    expect(cellAt(o, f, "src/loc.ts", 2, "qq")).toBe(D("src/loc.ts", 1, 6));
  });
  it("abstains on `export default <identifier>` (an export assignment is not a listed alias kind)", () => {
    const f = {
      "tsconfig.json": PKG,
      "src/d.ts": "const base = 1;\nexport default base;\n",
      "src/main.ts": 'import base from "./d.js";\nexport const z = base;\n',
    };
    const o = indexFiles(f, { inputComplete: true });
    expect(cellAt(o, f, "src/main.ts", 1, "base")).toBe("A");
  });
});

// ---- type-dependent names ---------------------------------------------------------------------------------------------------------
describe("member and type-dependent names", () => {
  const files = tsx;
  const out = indexFiles(files, { inputComplete: true });
  const at = (l: number, t: string, n = 0) => cellAt(out, files, "src/app.tsx", l, t, n);
  it("serves a component tag and abstains on intrinsic tags, attributes and member names", () => {
    expect(at(1, "Comp")).toBe(D("src/comp.tsx", 1, 13));
    expect(at(6, "Comp")).toBe(D("src/comp.tsx", 1, 13));
    expect(at(6, "div")).toBe("A");
    expect(at(6, "className")).toBe("A");
    expect(at(6, "foo")).toBe("A");
  });
  it("abstains on a qualified-name right side and a binding element property name", () => {
    expect(at(3, "Inner")).toBe("A");
    expect(at(5, "a")).toBe("A");
  });
  it("serves the binding declarations themselves", () => {
    expect(at(5, "renamed")).toBe(D("src/app.tsx", 5, 11));
    expect(at(7, "renamed")).toBe(D("src/app.tsx", 5, 11));
  });
});

// ---- file-level eligibility -----------------------------------------------------------------------------------------------------
describe("file-level eligibility", () => {
  it("a JavaScript file owned by a partial config is Tier B in full, a TypeScript file next to it is not", () => {
    const f: Record<string, string> = {
      "tsconfig.json": '{"extends":"@x/base","compilerOptions":{"allowJs":true},"include":["src"]}',
      "src/v.ts": "export const v = 1;\n",
      "src/j.js": 'import { v } from "./v.js";\nexport const w = v;\n',
      "src/t.ts": 'import { v } from "./v.js";\nexport const t = v;\n',
    };
    const o = indexFiles(f, { inputComplete: true });
    expect(cellAt(o, f, "src/t.ts", 1, "v")).toBe(D("src/v.ts", 1, 13));
    expect(cellAt(o, f, "src/j.js", 1, "v")).toBe("A");
    expect(cellAt(o, f, "src/j.js", 2, "w")).toBe("A"); // even its own declaration
    expect(tierABlock(o)?.variantsMax).toBe(6); // allowJs is the leaf's own, only the resolution kind varies
  });
  it("a config with another reason besides the package extends, a complete config and the inferred project are Tier B", () => {
    const f: Record<string, string> = {
      "tsconfig.json": PKG,
      "src/s.ts": "export const s = 1;\nexport const s2 = s;\n",
      "app/tsconfig.json": '{"extends":["@x/base","./missing.json"],"include":["."]}',
      "app/a.ts": "export const a = 1;\nexport const a2 = a;\n",
      "pkg/tsconfig.json": '{"include":["."]}',
      "pkg/p.ts": "export const p = 1;\nexport const p2 = p;\n",
      "loose.ts": "export const l = 1;\nexport const l2 = l;\n",
    };
    const o = indexFiles(f, { inputComplete: true });
    expect(o.coverage.configs.map((c) => [c.path, c.partialReasons.length > 0])).toEqual([
      ["app/tsconfig.json", true],
      ["pkg/tsconfig.json", false],
      ["tsconfig.json", true],
    ]);
    expect(cellAt(o, f, "src/s.ts", 2, "s")).toBe(D("src/s.ts", 1, 13)); // the one eligible config
    expect(cellAt(o, f, "app/a.ts", 2, "a")).toBe("A");
    expect(cellAt(o, f, "pkg/p.ts", 2, "p")).toBe("A"); // a complete config in a partial build abstains too (fail-closed reading)
    expect(cellAt(o, f, "loose.ts", 2, "l")).toBe("A");
    expect(tierAOf(o)).toBe(true);
  });
  it("a build whose only config is refused has no eligible file and no tag", () => {
    const f = {
      "tsconfig.json": '{"extends":["@x/base","./missing.json"]}',
      "a.ts": "export const a = 1;\nexport const b = a;\n",
    };
    const o = indexFiles(f, { inputComplete: true });
    expect(cellAt(o, f, "a.ts", 2, "a")).toBe("A");
    expect(tierAOf(o)).toBe(false);
  });
});

// ---- which options count as known -------------------------------------------------------------------------------------------------
describe("settings tried per hop: only options the leaf config's own compilerOptions do not set", () => {
  const body = {
    "src/a.ts": "export const a = 1;\n",
    "src/b.ts": 'import { a } from "./a.js";\nexport const b = a;\n',
  };
  const variants = (config: string, extra: Record<string, string> = {}): number | undefined =>
    tierABlock(indexFiles({ "tsconfig.json": config, ...body, ...extra }, { inputComplete: true }))?.variantsMax;
  it("tries V0 plus 5 resolution kinds x 2 allowJs values when the leaf sets neither", () => {
    expect(variants('{"extends":"@x/base","include":["src"]}')).toBe(11);
  });
  it("does not vary what the leaf sets", () => {
    expect(
      variants(
        '{"extends":"@x/base","compilerOptions":{"module":"esnext","moduleResolution":"bundler"},"include":["src"]}',
      ),
    ).toBe(3);
    expect(
      variants(
        '{"extends":"@x/base","compilerOptions":{"module":"node16","moduleResolution":"node16"},"include":["src"]}',
      ),
    ).toBe(3);
    expect(variants('{"extends":"@x/base","compilerOptions":{"allowJs":false},"include":["src"]}')).toBe(6);
    expect(
      variants(
        '{"extends":"@x/base","compilerOptions":{"allowJs":true,"moduleResolution":"node10"},"include":["src"]}',
      ),
    ).toBe(1);
  });
  it("does not trust a differently cased key: TypeScript calls it unknown (TS5025), so the config is not eligible at all", () => {
    expect(variants('{"extends":"@x/base","compilerOptions":{"ModuleResolution":"node16"},"include":["src"]}')).toBe(0);
  });
  it("does not treat a relative base before a package entry as known", () => {
    const base = '{"compilerOptions":{"moduleResolution":"bundler","allowJs":true}}';
    expect(variants('{"extends":["./rel.json","@x/base"],"include":["src"]}', { "rel.json": base })).toBe(11);
  });
});

// ---- build level gate -----------------------------------------------------------------------------------------------------------
describe("build-level gate: no tag and everything abstains", () => {
  const allAbstain = (o: ReturnType<typeof indexFiles>): void => {
    const cells = [...cellsOf(o.shards).values()];
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every((c) => c === "A")).toBe(true);
    expect(tierAOf(o)).toBe(false);
  };
  it("input not complete (also the default when the caller does not say)", () => {
    allAbstain(indexFiles(ky, { inputComplete: false }));
    allAbstain(indexFiles(ky));
  });
  it("a skipped file", () => {
    expect(tierAOf(indexFiles(ky, { inputComplete: true }))).toBe(true);
    const bad = new Map(snapshotOf(ky));
    bad.set("src/bad.ts", Uint8Array.from([0xff, 0xfe, 0x00, 0x41])); // not UTF-8: the file is skipped
    const o = indexBytes(bad, { inputComplete: true });
    expect(o.coverage.files.skipped).toBeGreaterThan(0);
    allAbstain(o);
  });
  it("a timeout after the first file rewrites the already written shards", () => {
    let t = 0;
    const o = indexFiles(ky, {
      inputComplete: true,
      maxMillis: 1000,
      now: () => t,
      onProgress: (done) => {
        if (done >= 1) t = 1e9;
      },
    });
    expect(o.coverage.limits.timedOut).toBe(true);
    allAbstain(o);
  });
  it("a config beyond the config limit", () => {
    const f: Record<string, string> = { ...ky };
    for (let i = 0; i < 205; i++) f[`z${String(i).padStart(3, "0")}/tsconfig.json`] = "{}";
    const o = indexFiles(f, { inputComplete: true });
    expect(o.coverage.limits.configsDropped).toBeGreaterThan(0);
    allAbstain(o);
  });
});

// ---- a complete build is untouched ------------------------------------------------------------------------------------------------
describe("a build with no partial config", () => {
  it("has no Tier A block, no tag and keeps its definitions and external labels", () => {
    const f = { ...ky, "tsconfig.json": COMPLETE };
    const o = indexFiles(f, { inputComplete: true });
    expect(o.status).toBe("complete");
    expect(tierAOf(o)).toBeUndefined();
    expect(tierABlock(o)).toBeUndefined();
    expect(cellAt(o, f, "src/main.ts", 5, "Array")).toBe("X");
  });
});

describe("analyze() passes the loader's inputComplete on to the indexer", () => {
  const verdictFor = (inputComplete: boolean) =>
    analyze({ language: "typescript", files: snapshotOf(ky), inputComplete, libFiles, inferredLib: SMALL_LIB });
  it("serves Tier A answers only when the input is complete", () => {
    const yes = verdictFor(true);
    const no = verdictFor(false);
    expect(yes.status === "partial" && [...cellsOf(yes.shards).values()].some(isServed)).toBe(true);
    expect(no.status === "partial" && [...cellsOf(no.shards).values()].every((c) => c === "A")).toBe(true);
  });
});
