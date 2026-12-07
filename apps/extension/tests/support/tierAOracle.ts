// Test-only support for the Tier A differential oracle (CIB-94, ADR-0016 section 6.1): the research harness idea (founder-test
// research partial-config, `harness_ky.test.ts`) made reproducible. A "variant" is the same snapshot whose package `extends` is
// replaced by a data-only relative base that sets plausible values of the options the missing package could have set; V0 keeps the
// package `extends` (today's partial build). The oracle asserts that every site Tier A serves in V0 has the identical definition
// in EVERY variant. Nothing here executes repository code: the snapshots are text only.
import ts from "typescript";
import { type IndexOptions, indexSnapshot } from "../../src/indexer/ts/indexSnapshot";
import { type Cell, cellsOf, isServed, libFiles, type TierAOutcome } from "./tierA";
import { snapshotOf } from "./tsLibs";

export type Base = { id: string; group: string; json: string };
const J = (co: Record<string, unknown>): string => JSON.stringify({ compilerOptions: co });

/** The synthetic variants of the research harness (resolution kinds, flags, adversarial relative-resolution options, lib changes). */
export const SYNTHETIC_BASES: readonly Base[] = [
  { id: "S-node10", group: "res", json: J({ module: "commonjs", moduleResolution: "node10" }) },
  { id: "S-node16", group: "res", json: J({ module: "node16", moduleResolution: "node16" }) },
  { id: "S-nodenext", group: "res", json: J({ module: "nodenext", moduleResolution: "nodenext" }) },
  { id: "S-bundler", group: "res", json: J({ module: "esnext", moduleResolution: "bundler" }) },
  { id: "S-classic", group: "res", json: J({ module: "esnext", moduleResolution: "classic" }) },
  {
    id: "S-strict-flags",
    group: "flags",
    json: J({
      strict: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      noImplicitOverride: true,
    }),
  },
  {
    id: "S-paths-baseUrl",
    group: "adversarial",
    json: J({ baseUrl: ".", paths: { "*": ["src/*", "src/utils/*"], "./core/*": ["./errors/*"] } }),
  },
  {
    id: "S-rootDirs",
    group: "adversarial",
    json: J({ rootDirs: ["src/core", "src/utils", "src/errors", "src/types"] }),
  },
  { id: "S-moduleSuffixes", group: "adversarial", json: J({ moduleSuffixes: [".ios", ".native", ""] }) },
  { id: "S-allowJs", group: "adversarial", json: J({ allowJs: true, checkJs: true }) },
  {
    id: "S-customConditions",
    group: "adversarial",
    json: J({ module: "esnext", moduleResolution: "bundler", customConditions: ["browser", "development"] }),
  },
  { id: "S-jsx-lib-es5", group: "lib", json: J({ jsx: "react-jsx", lib: ["ES5"], target: "es5" }) },
  { id: "S-lib-nodom", group: "lib", json: J({ lib: ["ES2023"] }) },
  {
    id: "S-allowImportingTs-vms",
    group: "flags",
    json: J({
      module: "esnext",
      moduleResolution: "bundler",
      allowImportingTsExtensions: true,
      verbatimModuleSyntax: true,
      resolveJsonModule: true,
      isolatedModules: true,
    }),
  },
  { id: "S-noResolve", group: "adversarial", json: J({ noResolve: true }) },
  { id: "S-esModuleInterop", group: "flags", json: J({ esModuleInterop: true, allowSyntheticDefaultImports: true }) },
  {
    id: "S-no-synthetic-default",
    group: "flags",
    json: J({ esModuleInterop: false, allowSyntheticDefaultImports: false }),
  },
  {
    id: "S-node16-allowJs",
    group: "adversarial",
    json: J({ module: "node16", moduleResolution: "node16", allowJs: true }),
  },
];

/** The extends spec V0 keeps (a package that is not in the snapshot) and the relative path variants use. */
export const MISSING_BASE = "@missing/base";

/** `files` with the root config's `extends` replaced: V0 (`base === null`) names a missing package, a variant a relative JSON file. */
export function withBase(
  files: Record<string, string>,
  base: string | null,
  configPath = "tsconfig.json",
): Record<string, string> {
  const read = ts.parseConfigFileTextToJson(configPath, files[configPath] as string);
  if (read.error !== undefined) throw new Error("bad config");
  const cfg = read.config as Record<string, unknown>;
  const out = { ...files };
  const dir = configPath.includes("/") ? configPath.slice(0, configPath.lastIndexOf("/") + 1) : "";
  if (base === null) cfg.extends = MISSING_BASE;
  else {
    cfg.extends = "./__injected/base.json";
    out[`${dir}__injected/base.json`] = base;
  }
  out[configPath] = JSON.stringify(cfg);
  return out;
}

export type Run = { out: TierAOutcome; cells: Map<string, Cell> };

/** Index `files` (text snapshot). `foldPartial: false` asks for the raw checker answers (the truth side of the oracle). */
export function run(files: Record<string, string>, extra: Record<string, unknown> = {}): Run {
  const out = indexSnapshot(snapshotOf(files), { libFiles, ...(extra as Partial<IndexOptions>) });
  if (out.status === "cancelled") throw new Error("cancelled");
  return { out, cells: cellsOf(out.shards) };
}

export type OracleResult = {
  /** V0 with Tier A on (what the product writes). */
  v0: Run;
  /** Sites Tier A served in V0. */
  served: number;
  variants: number;
  /** Sites Tier A served that some variant answered differently or not at all (must be empty). */
  violations: string[];
  /** Raw V0 definitions (no Tier A rules) identical in every variant: the research number, the upper bound of Tier A. */
  rawAgree: number;
  /** Raw V0 definitions (any variant answers or not): the base of the coverage fraction. */
  rawAnswered: number;
};

/**
 * V0 = `files` as given (package extends, Tier A on, input complete). Truth = the same files under each base with the fold OFF.
 * A served V0 site must be a definition with the identical target in every variant (and in raw V0).
 */
export function oracle(
  files: Record<string, string>,
  bases: readonly Base[],
  configPath = "tsconfig.json",
): OracleResult {
  const v0 = run(withBase(files, null, configPath), { inputComplete: true });
  const raw = run(withBase(files, null, configPath), { foldPartial: false });
  const truth = bases.map((b) => ({
    id: b.id,
    cells: run(withBase(files, b.json, configPath), { foldPartial: false }).cells,
  }));
  const violations: string[] = [];
  let served = 0;
  for (const [k, c] of v0.cells) {
    if (!isServed(c)) continue;
    served++;
    if (raw.cells.get(k) !== c) violations.push(`${k}: Tier A ${c} vs raw V0 ${raw.cells.get(k) ?? "MISSING"}`);
    for (const t of truth)
      if (t.cells.get(k) !== c) violations.push(`${k}: Tier A ${c} vs ${t.id} ${t.cells.get(k) ?? "MISSING"}`);
  }
  let rawAgree = 0;
  let rawAnswered = 0;
  for (const [k, c] of raw.cells) {
    if (!isServed(c)) continue;
    rawAnswered++;
    if (truth.every((t) => t.cells.get(k) === c)) rawAgree++;
  }
  return { v0, served, variants: truth.length, violations, rawAgree, rawAnswered };
}
