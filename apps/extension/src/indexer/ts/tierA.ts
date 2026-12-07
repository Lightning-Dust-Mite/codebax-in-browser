// Tier A eligibility (CIB-94, ADR-0016 section 6.1, S2 plan decisions 1-3 and 7). When a config is partial (a package `extends`
// whose file is not in the snapshot) the indexer cannot know options such as `moduleResolution` or `allowJs`. An occurrence is
// still served ("Tier A") if its definition is established without them: a declaration or same-file binding, or a chain of
// import/export aliases whose every hop is a relative specifier with an explicit `.js`/`.ts`/`.mjs`/`.cjs` extension that resolves
// to the same unique TypeScript file under every plausible setting. Everything else abstains. Pure over the checker and the
// snapshot host: no repository code is executed and nothing outside the snapshot is read.

import ts from "typescript";
import { LIB_DIR } from "./host";

/** Why an occurrence is not Tier A (the keys of `coverage.tierA.foldedByRule`). */
export type TierBRule =
  | "build-gate"
  | "ineligible-file"
  | "external"
  | "member"
  | "no-symbol"
  | "alias-kind"
  | "specifier-form"
  | "hop-unstable"
  | "hop-ambiguous"
  | "export-equals"
  | "synthetic-default"
  | "next-outside"
  | "walk-limit"
  | "multi-file"
  | "terminal";

/** Most alias steps (imports, re-exports, local export lists) one chain may take. */
export const MAX_ALIAS_HOPS = 16;

/** TypeScript-family source files: a JavaScript file's bindings and targets depend on `allowJs`/`checkJs`, so they are never Tier A. */
const TS_FAMILY = /\.(?:[cm]?ts|tsx)$/;
export const isTsFamily = (fileName: string): boolean => TS_FAMILY.test(fileName);

/** Specifier extension -> the extensions of the unique target file it may name (exact case). */
const TARGETS: ReadonlyMap<string, readonly string[]> = new Map([
  [".js", [".ts", ".tsx", ".d.ts"]],
  [".mjs", [".mts", ".d.mts"]],
  [".cjs", [".cts", ".d.cts"]],
  [".ts", [".ts"]],
]);

/** Lower-cased snapshot paths, sorted: answers "how many paths start with this prefix, ignoring case" in O(log n + matches). */
export class PathIndex {
  private readonly lower: string[];

  constructor(paths: readonly string[]) {
    this.lower = paths.map((p) => p.toLowerCase()).sort();
  }

  countPrefix(prefix: string): number {
    let lo = 0;
    let hi = this.lower.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.lower[mid] as string) < prefix) lo = mid + 1;
      else hi = mid;
    }
    let n = 0;
    for (let i = lo; i < this.lower.length && (this.lower[i] as string).startsWith(prefix); i++) n++;
    return n;
  }
}

/** Names of the keys the leaf config's OWN `compilerOptions` sets, exactly as written (a differently cased key is an unknown option: TS5025 makes the config ineligible). */
export function ownOptionKeys(configText: string | undefined): Set<string> {
  const keys = new Set<string>();
  if (configText === undefined) return keys;
  const read = ts.parseConfigFileTextToJson("tsconfig.json", configText);
  const co = (read.config as { compilerOptions?: unknown } | undefined)?.compilerOptions;
  if (read.error === undefined && typeof co === "object" && co !== null) for (const k of Object.keys(co)) keys.add(k);
  return keys;
}

const RESOLUTION_KINDS = [
  ts.ModuleResolutionKind.Classic,
  ts.ModuleResolutionKind.Node10,
  ts.ModuleResolutionKind.Node16,
  ts.ModuleResolutionKind.NodeNext,
  ts.ModuleResolutionKind.Bundler,
] as const;

/**
 * The settings a hop is resolved under: V0 (the options the build really uses) first, then every combination of the resolution
 * kind and `allowJs` for the options the leaf's own `compilerOptions` do NOT set. A value the leaf sets cannot be changed by a
 * missing base (the leaf wins), a value only a relative base sets can (a package entry listed after it overrides it), so the
 * leaf's own keys are the only known ones. Up to 11 settings.
 */
export function variantSettings(v0: ts.CompilerOptions, own: ReadonlySet<string>): ts.CompilerOptions[] {
  const kinds: (ts.ModuleResolutionKind | undefined)[] = own.has("moduleResolution")
    ? [undefined]
    : [...RESOLUTION_KINDS];
  const allowJs: (boolean | undefined)[] = own.has("allowJs") ? [undefined] : [false, true];
  const out: ts.CompilerOptions[] = [v0];
  for (const k of kinds)
    for (const a of allowJs) {
      if (k === undefined && a === undefined) continue;
      out.push({
        ...v0,
        ...(k === undefined ? {} : { moduleResolution: k }),
        ...(a === undefined ? {} : { allowJs: a }),
      });
    }
  return out;
}

export type Hop = { ok: true; file: string } | { ok: false; rule: TierBRule };

export type TierAContext = {
  host: ts.CompilerHost;
  paths: PathIndex;
  /** True when the build must stop (cancel or time budget): a hop then abstains and is not cached. */
  stop: () => boolean;
  settings: readonly ts.CompilerOptions[];
  /** (containing directory, specifier) -> verdict: each unique pair is resolved once per config. */
  hops: Map<string, Hop>;
};

export function createContext(
  host: ts.CompilerHost,
  paths: PathIndex,
  stop: () => boolean,
  settings: readonly ts.CompilerOptions[],
): TierAContext {
  return { host, paths, stop, settings, hops: new Map() };
}

/** Absolute virtual path of `spec` against `fromFile`'s directory (`..` pops); null if it climbs above the root. */
function joinRelative(fromFile: string, spec: string): string | null {
  const out = fromFile.split("/").slice(0, -1); // ["", "src", ...]
  for (const seg of spec.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length <= 1) return null;
      out.pop();
    } else out.push(seg);
  }
  return out.join("/");
}

const MODES = [ts.ModuleKind.ESNext, ts.ModuleKind.CommonJS] as const;

/**
 * One relative hop. Tier A only if: the specifier is `./` or `../` and ends in exactly `.js`, `.ts`, `.mjs` or `.cjs`; the file it
 * resolves to is the same under every setting (and, for the node16/nodenext family, in both module modes) and is the TypeScript
 * file the extension names; and it is the unique candidate: no other snapshot path starts with `<dir>/<stem>.` (ignoring case),
 * so no `moduleSuffixes` sibling, `.js`/`.d.ts` twin or case-only collision can exist.
 */
export function resolveHop(ctx: TierAContext, fromFile: string, spec: string): Hop {
  const dir = fromFile.slice(0, fromFile.lastIndexOf("/"));
  const cacheKey = `${dir}\0${spec}`;
  const known = ctx.hops.get(cacheKey);
  if (known !== undefined) return known;
  if (ctx.stop()) return { ok: false, rule: "hop-unstable" };
  const hop = computeHop(ctx, fromFile, spec);
  ctx.hops.set(cacheKey, hop);
  return hop;
}

function computeHop(ctx: TierAContext, fromFile: string, spec: string): Hop {
  const fail = (rule: TierBRule): Hop => ({ ok: false, rule });
  if (!(spec.startsWith("./") || spec.startsWith("../"))) return fail("specifier-form");
  const ext = [...TARGETS.keys()].find((e) => spec.endsWith(e));
  if (ext === undefined) return fail("specifier-form");
  const full = joinRelative(fromFile, spec.slice(0, spec.length - ext.length));
  if (full === null || full.endsWith("/") || full.endsWith(".d")) return fail("specifier-form");
  const expected = (TARGETS.get(ext) as readonly string[]).map((e) => `${full}${e}`);
  let first: string | undefined;
  for (const options of ctx.settings) {
    const kind = options.moduleResolution;
    const modes =
      kind === undefined || kind === ts.ModuleResolutionKind.Node16 || kind === ts.ModuleResolutionKind.NodeNext
        ? MODES
        : [undefined];
    for (const mode of modes) {
      const r = ts.resolveModuleName(spec, fromFile, options, ctx.host, undefined, undefined, mode).resolvedModule;
      if (r === undefined || r.isExternalLibraryImport === true) return fail("hop-unstable");
      if (first === undefined) first = r.resolvedFileName;
      else if (r.resolvedFileName !== first) return fail("hop-unstable");
    }
  }
  if (first === undefined || !expected.includes(first) || first.startsWith(`${LIB_DIR}/`)) return fail("hop-unstable");
  // the one-candidate rule: the resolved file is the only snapshot path with this stem prefix (case-insensitively)
  if (ctx.paths.countPrefix(`${full.slice(1)}.`.toLowerCase()) !== 1) return fail("hop-ambiguous");
  return { ok: true, file: first };
}

type Named = ts.Identifier | ts.PrivateIdentifier;

const isIntrinsicTag = (name: string): boolean => /^[a-z]/.test(name) || name.includes("-");

/** (a): names whose target depends on the type of another expression, not on lexical scope or an import. */
function isMemberName(id: Named): boolean {
  if (ts.isPrivateIdentifier(id)) return true;
  const p = id.parent;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return true;
  if (ts.isQualifiedName(p) && p.right === id) return true;
  if (ts.isBindingElement(p) && p.propertyName === id) return true;
  if (ts.isImportTypeNode(p) && p.qualifier === id) return true;
  if (ts.isJsxAttribute(p) && p.name === id) return true;
  if (ts.isJsxNamespacedName(p)) return true;
  if (
    (ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) &&
    p.tagName === id &&
    isIntrinsicTag(id.text)
  )
    return true;
  return false;
}

const declFile = (d: ts.Declaration): string => d.getSourceFile().fileName;

/** The module specifier literal an alias declaration imports from, `null` for a local `export {}` list, `undefined` for another kind. */
function aliasSource(
  d: ts.Declaration,
): { spec: ts.Expression | null; kind: "named" | "default" | "namespace" } | undefined {
  if (ts.isImportSpecifier(d)) return { spec: d.parent.parent.parent.moduleSpecifier, kind: "named" };
  if (ts.isImportClause(d)) return { spec: d.parent.moduleSpecifier, kind: "default" };
  if (ts.isNamespaceImport(d)) return { spec: d.parent.parent.moduleSpecifier, kind: "namespace" };
  if (ts.isExportSpecifier(d)) return { spec: d.parent.parent.moduleSpecifier ?? null, kind: "named" };
  return undefined;
}

/**
 * Is the occurrence `id` (whose symbol the caller resolved to a definition in a non-lib file) Tier A? Returns null when it is, the
 * rule that refuses it otherwise. Walks the alias chain one step at a time (`getImmediateAliasedSymbol`, at most 16 steps) and
 * checks every step; the final symbol must be the one `getAliasedSymbol` gives (what the shard records).
 */
export function tierBRule(checker: ts.TypeChecker, sf: ts.SourceFile, id: Named, ctx: TierAContext): TierBRule | null {
  if (isMemberName(id)) return "member";
  let symbol: ts.Symbol | undefined;
  if (ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id)
    symbol = checker.getShorthandAssignmentValueSymbol(id.parent);
  symbol ??= checker.getSymbolAtLocation(id);
  if (symbol === undefined) return "no-symbol";
  const start = symbol;
  let file = sf.fileName;
  let steps = 0;
  while (symbol.flags & ts.SymbolFlags.Alias) {
    if (++steps > MAX_ALIAS_HOPS) return "walk-limit";
    const decls = symbol.declarations;
    if (decls === undefined || decls.length !== 1) return "alias-kind";
    const d = decls[0] as ts.Declaration;
    if (declFile(d) !== file) return "multi-file";
    const source = aliasSource(d);
    if (source === undefined) return "alias-kind";
    const next = checker.getImmediateAliasedSymbol(symbol);
    if (next === undefined) return "next-outside";
    let nextFile = file;
    if (source.spec !== null) {
      if (!ts.isStringLiteral(source.spec)) return "specifier-form";
      const hop = resolveHop(ctx, file, source.spec.text);
      if (!hop.ok) return hop.rule;
      nextFile = hop.file;
      // `export =` rebinds default, namespace and named imports through esModuleInterop and the type of the exported value
      const mod = checker.getSymbolAtLocation(source.spec);
      if (mod === undefined || mod.exports?.has("export=" as ts.__String) !== false) return "export-equals";
      if (source.kind === "default" && next.escapedName !== "default") return "synthetic-default";
    }
    const nd = next.declarations;
    if (nd === undefined || nd.length === 0 || nd.some((x) => declFile(x) !== nextFile)) return "next-outside";
    symbol = next;
    file = nextFile;
  }
  const full = start.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(start) : start;
  if (full !== symbol || symbol.flags & ts.SymbolFlags.Transient) return "terminal";
  const decls = symbol.declarations;
  if (decls === undefined || decls.length === 0) return "terminal";
  if (decls.some((x) => declFile(x) !== file)) return "multi-file";
  if (file.startsWith(`${LIB_DIR}/`) || !isTsFamily(file)) return "terminal";
  return null;
}
