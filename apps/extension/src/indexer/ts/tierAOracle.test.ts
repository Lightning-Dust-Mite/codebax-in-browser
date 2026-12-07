// CIB-94 (S2b1): the differential oracle of the Tier A pass (S2 plan "Tests"; ADR-0016 section 6.1). Tier A must be a SUBSET of the
// sites where every plausible base agrees. Three layers:
//  1. a mini-oracle on hand-written fixtures with adversarial bases (always runs);
//  2. TypeScript's own resolver pinned for the facts the rules rest on (rootDirs, explicit extensions);
//  3. the research snapshots (ky, query-core, zustand, ofetch), gated on CBX_TIERA_ORACLE_DIR.
//
// How to run layer 3 (data only, nothing from the snapshots is executed). The directory holds `ky_snapshot.json`,
// `query-core.json`, `zustand.json`, `ofetch.json` (each `{ "<path>": "<text>" }`, made by founder-test/research/partial-config/
// scripts/tar_to_json.py from the project tarballs) and optionally `bases_registry.json` (founder-test/research/partial-config/
// data, the real @sindresorhus/tsconfig etc. bases):
//   CBX_TIERA_ORACLE_DIR=/path/to/dir pnpm --filter @codebax/extension exec vitest run src/indexer/ts/tierAOracle.test.ts
// Heavy (about 35 index runs of ky and 20 of each other): run it serially after the resource admission check.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { libFiles } from "../../../tests/support/tierA";
import { exportEq, forms, ky, qc, traps, tsx } from "../../../tests/support/tierAFixtures";
import { type Base, oracle, SYNTHETIC_BASES } from "../../../tests/support/tierAOracle";
import { snapshotOf } from "../../../tests/support/tsLibs";
import { createSnapshotVfs } from "./host";

describe("mini-oracle: Tier A is a subset of the sites where every base agrees", () => {
  const fixtures: [string, Record<string, string>][] = [
    ["ky-like", ky],
    ["query-core-like", qc],
    ["traps", traps],
    ["specifier forms", forms],
    ["export =", exportEq],
    ["tsx", tsx],
  ];
  for (const [name, files] of fixtures) {
    it(`${name}: no served site differs under any of ${SYNTHETIC_BASES.length} bases`, { timeout: 120_000 }, () => {
      const r = oracle(files, SYNTHETIC_BASES);
      expect(r.violations).toEqual([]);
      expect(r.served).toBeGreaterThan(0); // not vacuous: something is served
      expect(r.served).toBeLessThanOrEqual(r.rawAgree);
    });
  }
  it("is not vacuous on the traps: some raw V0 definitions DO differ between bases, and none of those is served", {
    timeout: 120_000,
  }, () => {
    const r = oracle(traps, SYNTHETIC_BASES);
    expect(r.rawAgree).toBeLessThan(r.rawAnswered);
  });
});

describe("pinned TypeScript resolution facts", () => {
  type Setting = { id: string; options: ts.CompilerOptions };
  const kinds = {
    classic: ts.ModuleResolutionKind.Classic,
    node10: ts.ModuleResolutionKind.Node10,
    node16: ts.ModuleResolutionKind.Node16,
    nodenext: ts.ModuleResolutionKind.NodeNext,
    bundler: ts.ModuleResolutionKind.Bundler,
  } as const;
  const settings: Setting[] = [];
  for (const [k, v] of Object.entries(kinds))
    for (const allowJs of [false, true])
      settings.push({ id: `${k}/allowJs=${allowJs}`, options: { moduleResolution: v, allowJs } });
  const resolve = (
    files: Record<string, string>,
    spec: string,
    from: string,
    extra: ts.CompilerOptions,
    s: Setting,
    mode?: ts.ResolutionMode,
  ): string | undefined => {
    const vfs = createSnapshotVfs(snapshotOf(files), libFiles, () => false);
    return ts.resolveModuleName(spec, from, { ...s.options, ...extra }, vfs.compilerHost, undefined, undefined, mode)
      .resolvedModule?.resolvedFileName;
  };

  it("rootDirs never re-roots a relative specifier that already resolves in its own directory", () => {
    const files = { "src/a.ts": "", "src/x.ts": "", "gen/x.ts": "" };
    for (const s of settings)
      for (const rootDirs of [
        ["/gen", "/src"],
        ["/src", "/gen"],
        ["/src/", "/gen/"],
      ]) {
        expect(resolve(files, "./x.js", "/src/a.ts", { rootDirs }, s), `${s.id} ${rootDirs}`).toBe("/src/x.ts");
        expect(resolve(files, "./x.js", "/src/a.ts", {}, s), s.id).toBe("/src/x.ts");
      }
  });
  it("rootDirs only ADDS a resolution when the file is absent from the importing directory (which V0 would not resolve)", () => {
    const files = { "src/a.ts": "", "gen/x.ts": "" };
    const s: Setting = { id: "bundler", options: { moduleResolution: ts.ModuleResolutionKind.Bundler } };
    expect(resolve(files, "./x.js", "/src/a.ts", {}, s)).toBeUndefined();
    expect(resolve(files, "./x.js", "/src/a.ts", { rootDirs: ["/src", "/gen"] }, s)).toBe("/gen/x.ts");
  });
  it("moduleSuffixes retargets `./b.js` to a suffixed sibling (what the unique-candidate rule exists for)", () => {
    const files = { "src/a.ts": "", "src/b.ts": "", "src/b.ios.ts": "" };
    const s = settings[0] as Setting;
    expect(resolve(files, "./b.js", "/src/a.ts", {}, s)).toBe("/src/b.ts");
    expect(resolve(files, "./b.js", "/src/a.ts", { moduleSuffixes: [".ios", ""] }, s)).toBe("/src/b.ios.ts");
  });
  it("a JavaScript-only target resolves with or without allowJs (the pass must check the extension); with both files b.ts wins (the sibling rule is belt and braces)", () => {
    const bundler = { moduleResolution: ts.ModuleResolutionKind.Bundler };
    const settingFor = (allowJs: boolean): Setting => ({ id: `allowJs=${allowJs}`, options: { ...bundler, allowJs } });
    const jsOnly = { "src/a.ts": "", "src/b.js": "" };
    expect(resolve(jsOnly, "./b.js", "/src/a.ts", {}, settingFor(false))).toBe("/src/b.js");
    expect(resolve(jsOnly, "./b.js", "/src/a.ts", {}, settingFor(true))).toBe("/src/b.js");
    const both = { "src/a.ts": "", "src/b.ts": "", "src/b.js": "" };
    expect(resolve(both, "./b.js", "/src/a.ts", {}, settingFor(false))).toBe("/src/b.ts");
    expect(resolve(both, "./b.js", "/src/a.ts", {}, settingFor(true))).toBe("/src/b.ts");
  });
  it("explicit `.js`/`.mjs`/`.cjs`/`.ts` relative specifiers resolve to the same file under all 10 resolution settings and both modes", () => {
    const files = { "src/a.ts": "", "src/x.ts": "", "src/m.mts": "", "src/c.cts": "", "src/t.ts": "", "src/y.tsx": "" };
    const cases: [string, string][] = [
      ["./x.js", "/src/x.ts"],
      ["./m.mjs", "/src/m.mts"],
      ["./c.cjs", "/src/c.cts"],
      ["./t.ts", "/src/t.ts"],
      ["./y.js", "/src/y.tsx"],
    ];
    const seen: Record<string, Set<string>> = {};
    for (const [spec, expected] of cases) {
      seen[spec] = new Set();
      for (const s of settings)
        for (const mode of [undefined, ts.ModuleKind.ESNext, ts.ModuleKind.CommonJS] as const)
          seen[spec]?.add(String(resolve(files, spec, "/src/a.ts", {}, s, mode)));
      // Pinned: the set of results across settings. A spec outside the Tier A stable set would show more than the expected file.
      expect([...(seen[spec] ?? [])], spec).toEqual([expected]);
    }
  });
});

// ---- layer 3 ---------------------------------------------------------------------------------------------------------------------
const DIR = process.env.CBX_TIERA_ORACLE_DIR;
const real = DIR === undefined ? describe.skip : describe;

function load(name: string, keepAll: boolean): Record<string, string> {
  const all = JSON.parse(fs.readFileSync(path.join(DIR as string, name), "utf8")) as Record<string, string>;
  if (keepAll) return all;
  const out: Record<string, string> = {};
  // the research filter: the root tsconfig only, no docs or examples
  for (const [k, v] of Object.entries(all)) {
    if (/(^|\/)tsconfig[^/]*\.json$/.test(k) && k !== "tsconfig.json") continue;
    if (k.startsWith("docs/") || k.startsWith("examples/")) continue;
    out[k] = v;
  }
  return out;
}

function realBases(): Base[] {
  const f = path.join(DIR as string, "bases_registry.json");
  if (!fs.existsSync(f)) return [];
  const reg = JSON.parse(fs.readFileSync(f, "utf8")) as Record<
    string,
    { versions: Record<string, { files: Record<string, { text: string }> }> }
  >;
  const pick = (id: string, pkg: string, ver: string, file = "tsconfig.json"): Base[] => {
    const text = reg[pkg]?.versions[ver]?.files[file]?.text;
    return text === undefined ? [] : [{ id, group: "real", json: text }];
  };
  return [
    ...["8.1.0", "9.0.0", "8.0.0", "7.0.0", "6.0.0", "3.0.1", "0.9.0"].flatMap((v) =>
      pick(`R-sind-${v}`, "@sindresorhus/tsconfig", v),
    ),
    ...pick("R-strictest", "@tsconfig/strictest", "2.0.9"),
    ...pick("R-node20", "@tsconfig/node20", "20.1.11"),
    ...pick("R-node18", "@tsconfig/node18", "2.0.0"),
    ...pick("R-vue", "@vue/tsconfig", "0.9.1"),
    ...pick("R-docusaurus", "@docusaurus/tsconfig", "3.10.2"),
    ...pick("R-tts-bundler-dom", "@total-typescript/tsconfig", "1.0.4", "bundler/dom.json"),
    ...pick("R-tts-tsc-dom-app", "@total-typescript/tsconfig", "1.0.4", "tsc/dom/app.json"),
    ...pick("R-recommended", "@tsconfig/recommended", "1.0.14"),
  ];
}

real("research snapshots (gated: CBX_TIERA_ORACLE_DIR)", () => {
  const snaps: [string, string, boolean][] = [
    ["ky", "ky_snapshot.json", true],
    ["query-core", "query-core.json", false],
    ["zustand", "zustand.json", false],
    ["ofetch", "ofetch.json", false],
  ];
  for (const [name, file, keepAll] of snaps) {
    it(`${name}: every served site agrees in V0 and in all variants`, { timeout: 900_000 }, () => {
      const files = load(file, keepAll);
      const bases = [...SYNTHETIC_BASES, ...(name === "ky" ? realBases() : [])];
      const r = oracle(files, bases);
      const total = r.v0.out.coverage.occurrences.total;
      const b = (
        r.v0.out.coverage as { tierA?: { served: number; folded: number; foldedByRule: Record<string, number> } }
      ).tierA;
      console.info(
        `ORACLE ${name}: variants=${r.variants} occurrences=${total} rawAnswered=${r.rawAnswered} rawAgreeAll=${r.rawAgree} tierAServed=${r.served} violations=${r.violations.length} folded=${JSON.stringify(b?.foldedByRule)}`,
      );
      expect(r.violations.slice(0, 20)).toEqual([]);
      expect((r.v0.out as { tierA?: boolean }).tierA, "non-vacuous: the build is Tier A eligible").toBe(true);
      expect(r.served, "non-vacuous: Tier A serves something").toBeGreaterThan(0);
      expect(r.served).toBeLessThanOrEqual(r.rawAgree);
    });
  }
});
