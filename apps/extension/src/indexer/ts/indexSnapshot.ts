// Whole-snapshot definition indexer (CIB-28, ADR-0006 section 3): every identifier occurrence in a project file is mapped, with the
// TypeScript checker, to the declaration it denotes, and written as a CBXS definition shard (src/defShard.ts). Rules, from the
// founder decisions of 2026-12-03 and ADR-0004 / PROTOCOL A9:
//  - alias tokens (`import { x as y }`, `export { x as y } from`) resolve THROUGH every alias to the original declaration;
//  - a constructor call `new C()` maps to the class declaration (the symbol the checker returns for `C` is the class);
//  - a symbol declared only in a lib file is FLAG_EXTERNAL (the UI may label it, never navigates);
//  - anything the checker cannot resolve (unresolved import, property of an `any`, ...) is FLAG_ABSTAIN and counted by reason:
//    there is no lexical-name fallback, ever;
//  - overloads and merged declarations map to the FIRST declaration. CBXS v1 has one target per occurrence, so the other
//    declarations are not recorded in the shard; occurrences with several declarations are only counted (`multiDeclaration`).
//
// Partial configs (CIB-94, ADR-0016 section 6.1): when a config is partial (a package `extends` not in the snapshot), an occurrence
// is written as an answer only if it is Tier A (src/indexer/ts/tierA.ts); every other occurrence, external labels included, is
// FLAG_ABSTAIN with target 0. A build with no partial config never takes this path and its shards are byte-identical to before.
//
// Cancellation is cooperative: the token is checked before each project, between files and, after each yield, inside a file. The
// checker call itself is synchronous and cannot be interrupted here; the hard-terminate mechanism of ADR-0006 section 4 (terminate
// the worker) belongs to the offscreen worker of a later phase.
//
// Yielding (CIB-154): the build is one generator, `indexSteps`, that yields at its checkpoints (before each program, before each file,
// every YIELD_NODE_MASK + 1 syntax nodes inside a file). `indexSnapshot` drains it without ever waiting, so its output is exactly the
// pre-CIB-154 synchronous output; `indexSnapshotYielding` hands the event loop back (one macrotask) whenever a time slice has been
// used up, so a queued `cancel` message is handled at the next checkpoint. Both run the same code, so their outputs are identical.

import ts from "typescript";
import { decodeShard, encodeShard, FLAG_ABSTAIN, FLAG_EXTERNAL, MAX_PATH_TABLE_BYTES, MAX_PATHS } from "../../defShard";
import { encodeHoverShard, MAX_HOVER_STRING_BYTES } from "../../hoverShard";
import { type Clock, DEFAULT_PHASE_BUDGETS, defaultClock, usableMillis } from "../../phaseBudgets";
import { createSnapshotVfs, LIB_DIR, type LibFiles, type PathSkip, type SnapshotBytes, type SnapshotVfs } from "./host";
import { type ProjectPlan, planProjects } from "./projects";
import {
  createContext,
  isTsFamily,
  ownOptionKeys,
  PathIndex,
  type TierAContext,
  type TierBRule,
  tierBRule,
  variantSettings,
} from "./tierA";
import { yieldTurn } from "./yieldTurn";

/** Most programs (one per config with owned files, plus the inferred one) one snapshot may build. */
export const MAX_PROGRAMS = 200;

/** Milliseconds of work between two event-loop yields of `indexSnapshotYielding` (CIB-154; the cancel budget is 250 ms). */
export const YIELD_SLICE_MS = 25;
/** A checkpoint is offered every `YIELD_NODE_MASK + 1` syntax nodes inside a file. */
const YIELD_NODE_MASK = 15;

export type CancellationToken = { isCancellationRequested(): boolean };

export type IndexOptions = {
  /** Lib .d.ts texts by base name. Missing libs make dependent symbols abstain (listed in `coverage.missingLibs`). */
  libFiles: LibFiles;
  cancel?: CancellationToken;
  /** Whole-build time budget in milliseconds (default `DEFAULT_PHASE_BUDGETS.indexBuildMillis`); past it the build stops with `partial`. */
  maxMillis?: number;
  /** Monotonic millisecond clock for the budget; tests inject one. Defaults to `performance.now`. */
  now?: Clock;
  /** Lib files for files no config owns; defaults to ES2022 + DOM. */
  inferredLib?: readonly string[];
  /**
   * Also write hover shards (CBXH, ADR-0012): per referencing file, the declaration header of every occurrence whose target has
   * source text, as plain strings cut from the AST (no checker-rendered types). Off by default; the CBXS output is byte-identical
   * either way. Absent from the outcome unless set.
   */
  hover?: boolean;
  /**
   * Real file counts: `done` files handled so far (indexed or skipped) of `total` files the plan assigns to a program. Called before
   * each file (the first call has `done` 0, so the total is known early) and once at the end of a build that ran to the end (`done`
   * equals `total`); never after a cancel or a budget stop. Called per file: the caller throttles. A throwing hook is ignored.
   */
  onProgress?: (done: number, total: number) => void;
  /**
   * The caller's statement that the snapshot holds every file of the version. The Tier A one-candidate rule is only sound over a
   * complete file list, so without `true` a build with a partial config is never eligible (everything abstains). Default false.
   */
  inputComplete?: boolean;
  /**
   * `false` turns the partial-config fold off: the raw checker answers are written, as before CIB-94. For the differential oracle
   * and research only (the truth side of the comparison); product code never sets it and such an outcome carries `tierA: false`.
   */
  foldPartial?: boolean;
};

export type FileSkip =
  | PathSkip
  | "not-utf8"
  | "not-in-program"
  | "shard-invalid"
  | "too-large"
  | "parse-error"
  | "checker-error"
  | "program-error"
  | "program-limit";
export type AbstainReason =
  | "unresolved-alias"
  | "no-symbol"
  | "no-declaration"
  | "path-table-full"
  /** A build with a partial config: the occurrence resolved, but Tier A could not establish it (see `coverage.tierA`). */
  | "not-tier-a";

export type IndexCoverage = {
  files: { indexed: number; skipped: number; skippedByReason: Partial<Record<FileSkip, number>>; inferred: number };
  occurrences: {
    total: number;
    answered: number;
    external: number;
    abstained: number;
    abstainedByReason: Partial<Record<AbstainReason, number>>;
    /** Occurrences whose symbol has several declarations (overloads, merges): the shard holds only the first. */
    multiDeclaration: number;
  };
  /** Module specifiers (import/export/require/dynamic import) the compiler could not resolve, by kind. */
  unresolvedSpecifiers: { package: number; relative: number; paths: number };
  configs: { path: string; kind: "tsconfig" | "jsconfig"; partial: boolean; partialReasons: string[]; files: number }[];
  /** Bounds that were hit: configs not parsed, programs not built (limit) or that threw (failed). */
  limits: {
    configsDropped: number;
    programsDropped: number;
    programsFailed: number;
    aborted: boolean;
    /** Present (true) only when the index-build time budget stopped the build. */
    timedOut?: true;
  };
  missingLibs: string[];
  cancelled: boolean;
  /** Present only when a partial config made the build fold (CIB-94): what Tier A served and why the rest abstained. */
  tierA?: {
    /** Files that were checked against the Tier A rules (TypeScript files of configs whose only reasons are package extends). */
    eligibleFiles: number;
    /** Occurrences written as definitions. */
    served: number;
    /** Occurrences that resolved (a definition or an external label) but were written FLAG_ABSTAIN, in total and by the rule. */
    folded: number;
    foldedByRule: Partial<Record<TierBRule, number>>;
    /** Unique (directory, specifier) hops resolved under the settings, and the most settings tried for one hop. */
    hops: number;
    variantsMax: number;
  };
  /** Present only when `IndexOptions.hover` was set. */
  hover?: {
    /** Occurrences given a hover entry. */
    entries: number;
    /** Answered or external occurrences whose declaration has no header text (abstentions are in `occurrences.abstained`). */
    withoutHeader: number;
    /** Entries whose header was cut to the 512 B bound. */
    truncated: number;
    shards: number;
    /** Hover shards the codec refused (for example over its size bound): that file has no hover. */
    shardsDropped: number;
  };
};

export type IndexOutcome =
  | {
      status: "complete";
      shards: Map<string, Uint8Array>;
      hoverShards?: Map<string, Uint8Array>;
      coverage: IndexCoverage;
    }
  | { status: "cancelled"; coverage: IndexCoverage }
  /** The job hit a bound or an unexpected exception (`coverage.limits`, a `pattern-limit` config): `shards` holds what was built. Never publish as complete. */
  | {
      status: "partial";
      shards: Map<string, Uint8Array>;
      hoverShards?: Map<string, Uint8Array>;
      coverage: IndexCoverage;
      /**
       * True only when the build is eligible for Tier A serving (CIB-94): a partial config folded the shards, the input is complete,
       * nothing was skipped, no limit was hit and at least one file was checked. Then the answers in `shards` are exactly the Tier A
       * ones; otherwise every occurrence abstains and no consumer may tag the build as serving.
       */
      tierA: boolean;
    };

type Header = { text: string; truncated: boolean } | null;
type Target =
  | { kind: "definition"; file: string; line: number; col: number; multi: boolean; header: Header }
  | { kind: "external"; header: Header }
  | { kind: "abstain"; reason: AbstainReason };

const lineStartsCache = new WeakMap<ts.SourceFile, number[]>();

/** Line starts split on `\n` only (a `\r\n` pair ends at its `\n`): the same convention as the scorer and the page DOM. */
function lineStarts(sf: ts.SourceFile): number[] {
  let starts = lineStartsCache.get(sf);
  if (starts === undefined) {
    starts = [0];
    const t = sf.text;
    for (let i = t.indexOf("\n"); i >= 0; i = t.indexOf("\n", i + 1)) starts.push(i + 1);
    lineStartsCache.set(sf, starts);
  }
  return starts;
}

/** 1-based line and 0-based UTF-16 column of a position. */
function lineCol(sf: ts.SourceFile, pos: number): { line: number; col: number } {
  const starts = lineStarts(sf);
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if ((starts[mid] as number) <= pos) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, col: pos - (starts[lo] as number) };
}

function isLibFile(sf: ts.SourceFile): boolean {
  return sf.fileName.startsWith(`${LIB_DIR}/`);
}

/** Declaration to report: the class itself for a class symbol, otherwise the first declaration. */
function pickDeclaration(symbol: ts.Symbol, decls: readonly ts.Declaration[]): ts.Declaration {
  if (symbol.flags & ts.SymbolFlags.Class) {
    const cls = decls.find((d) => ts.isClassLike(d));
    if (cls !== undefined) return cls;
  }
  return decls[0] as ts.Declaration;
}

const headerCache = new WeakMap<ts.Declaration, Header>();

/** Whitespace-collapsed, well-formed `text` of at most MAX_HOVER_STRING_BYTES UTF-8 bytes, cut on a code-point boundary with "…". */
function clampHeader(raw: string): Header {
  const text = raw.replace(/\s+/g, " ").trim().toWellFormed();
  if (text === "") return null;
  if (encoder.encode(text).length <= MAX_HOVER_STRING_BYTES) return { text, truncated: false };
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const n = encoder.encode(ch).length;
    if (bytes + n > MAX_HOVER_STRING_BYTES - 3) break; // "…" is 3 bytes
    out += ch;
    bytes += n;
  }
  return { text: `${out}…`, truncated: true };
}

/** The declaration's header cut from the source: no body, no initializer, no checker output. null when it has no usable text. */
function headerOf(decl: ts.Declaration): Header {
  if (headerCache.has(decl)) return headerCache.get(decl) as Header;
  const sf = decl.getSourceFile();
  const start = decl.getStart(sf);
  let end: number | undefined;
  let prefix = "";
  if (ts.isFunctionLike(decl)) {
    end = (decl as ts.FunctionLikeDeclaration).body?.getStart(sf) ?? decl.end;
  } else if (ts.isClassLike(decl) || ts.isInterfaceDeclaration(decl) || ts.isEnumDeclaration(decl)) {
    end =
      decl
        .getChildren(sf)
        .find((c) => c.kind === ts.SyntaxKind.OpenBraceToken)
        ?.getStart(sf) ?? decl.end;
  } else if (ts.isModuleDeclaration(decl)) {
    end = decl.body?.getStart(sf) ?? decl.end;
  } else if (ts.isTypeAliasDeclaration(decl) || ts.isTypeParameterDeclaration(decl)) {
    end = decl.end;
  } else if (
    ts.isVariableDeclaration(decl) ||
    ts.isParameter(decl) ||
    ts.isPropertySignature(decl) ||
    ts.isPropertyDeclaration(decl)
  ) {
    end = (decl.type ?? decl.name).end;
    if (ts.isVariableDeclaration(decl) && ts.isVariableDeclarationList(decl.parent)) {
      const f = decl.parent.flags;
      prefix = f & ts.NodeFlags.Const ? "const " : f & ts.NodeFlags.Let ? "let " : "var ";
      // `export`/`declare` sit on the enclosing statement, outside the declaration node (H2).
      const stmt = decl.parent.parent;
      if (ts.isVariableStatement(stmt))
        prefix =
          `${(stmt.modifiers ?? []).map((m) => sf.text.slice(m.getStart(sf), m.end)).join(" ")} ${prefix}`.trimStart();
    }
  } else {
    end = ts.getNameOfDeclaration(decl)?.end; // enum member, property assignment, binding element, ...
  }
  const header = end === undefined || end <= start ? null : clampHeader(prefix + sf.text.slice(start, end));
  headerCache.set(decl, header);
  return header;
}

function resolveIdentifier(checker: ts.TypeChecker, id: ts.Identifier | ts.PrivateIdentifier, hover: boolean): Target {
  let symbol: ts.Symbol | undefined;
  const parent = id.parent;
  if (parent !== undefined && ts.isShorthandPropertyAssignment(parent) && parent.name === id)
    symbol = checker.getShorthandAssignmentValueSymbol(parent);
  symbol ??= checker.getSymbolAtLocation(id);
  if (symbol === undefined) return { kind: "abstain", reason: "no-symbol" };
  if (symbol.flags & ts.SymbolFlags.Alias) {
    const target = checker.getAliasedSymbol(symbol);
    if (target.declarations === undefined || target.declarations.length === 0)
      return { kind: "abstain", reason: "unresolved-alias" };
    symbol = target;
  }
  const decls = symbol.declarations;
  if (decls === undefined || decls.length === 0) return { kind: "abstain", reason: "no-declaration" };
  const decl = pickDeclaration(symbol, decls);
  const sf = decl.getSourceFile();
  const header = hover ? headerOf(decl) : null;
  if (isLibFile(sf)) return { kind: "external", header };
  const name = ts.getNameOfDeclaration(decl) ?? decl;
  const { line, col } = lineCol(sf, name.getStart(sf));
  return { kind: "definition", file: sf.fileName.slice(1), line, col, multi: decls.length > 1, header };
}

function specifierKind(spec: string, options: ts.CompilerOptions): "package" | "relative" | "paths" {
  if (spec.startsWith(".")) return "relative";
  for (const pattern of Object.keys(options.paths ?? {})) {
    const star = pattern.indexOf("*");
    if (star < 0 ? pattern === spec : spec.startsWith(pattern.slice(0, star)) && spec.endsWith(pattern.slice(star + 1)))
      return "paths";
  }
  return "package";
}

/** The module specifier string literal if `node` is one (import/export declaration, `import x = require()`, `import()`/`require()`). */
function isModuleSpecifier(node: ts.Node): node is ts.StringLiteralLike {
  if (!ts.isStringLiteralLike(node)) return false;
  const p = node.parent;
  if (p === undefined) return false;
  if ((ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) && p.moduleSpecifier === node) return true;
  if (ts.isExternalModuleReference(p) && p.expression === node) return true;
  if (ts.isCallExpression(p) && p.arguments[0] === node) {
    return (
      p.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(p.expression) && p.expression.text === "require")
    );
  }
  return false;
}

const encoder = new TextEncoder();

type Counters = {
  indexed: number;
  skipped: Partial<Record<FileSkip, number>>;
  total: number;
  answered: number;
  external: number;
  abstained: Partial<Record<AbstainReason, number>>;
  multi: number;
  unresolved: { package: number; relative: number; paths: number };
  hover: { entries: number; withoutHeader: number; truncated: number; shards: number; shardsDropped: number };
  tier: {
    eligibleFiles: number;
    served: number;
    foldedByRule: Partial<Record<TierBRule, number>>;
    /** Files whose shard holds at least one served answer (rewritten to all-abstain if the build fails its gate). */
    servedFiles: string[];
    hoverByFile: Map<string, { entries: number; truncated: number }>;
  };
};

/** What `indexFile` needs to fold a partial-config file: the Tier A check, or the reason the whole file abstains. */
type Fold = { check: ((id: ts.Identifier | ts.PrivateIdentifier) => TierBRule | null) | null; whole: TierBRule };

function* indexFile(
  checker: ts.TypeChecker,
  sf: ts.SourceFile,
  key: string,
  options: ts.CompilerOptions,
  c: Counters,
  hover: Map<string, Uint8Array> | null,
  fold: Fold | null,
  stopped: () => boolean,
): Generator<void, Uint8Array | null, boolean> {
  const paths: string[] = [key];
  const pathIndex = new Map<string, number>([[key, 0]]);
  let pathBytes = encoder.encode(key).length;
  const occ: number[] = [];
  const targets: number[] = [];
  const flags: number[] = [];
  const hoverEntries: number[] = [];
  const hoverStrings: string[] = [];
  const hoverIndex = new Map<string, number>();
  let hoverTruncated = 0;
  let hoverMissing = 0;
  let prevLine = 0;
  let prevEnd = 0;
  let total = 0;
  let answered = 0;
  let external = 0;
  let multi = 0;
  const abstained: Partial<Record<AbstainReason, number>> = {};
  const unresolved = { package: 0, relative: 0, paths: 0 };
  let servedHere = 0;
  if (fold?.check) c.tier.eligibleFiles++;

  const tableIndex = (file: string): number | null => {
    const known = pathIndex.get(file);
    if (known !== undefined) return known;
    const bytes = pathBytes + 1 + encoder.encode(file).length;
    if (paths.length >= MAX_PATHS || bytes > MAX_PATH_TABLE_BYTES) return null;
    pathIndex.set(file, paths.length);
    paths.push(file);
    pathBytes = bytes;
    return paths.length - 1;
  };

  const stack: ts.Node[] = [sf];
  let ticks = 0;
  while (stack.length > 0) {
    if ((++ticks & YIELD_NODE_MASK) === 0) {
      // A cancel that arrived while this file was suspended ends it now; nothing of the file has been recorded yet.
      if ((yield) && stopped()) return null;
    }
    const node = stack.pop() as ts.Node;
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      const start = node.getStart(sf);
      const { line, col } = lineCol(sf, start);
      const end = col + (node.end - start);
      if (line > prevLine || col >= prevEnd) {
        let target = resolveIdentifier(checker, node, hover !== null);
        if (fold !== null && (target.kind === "definition" || target.kind === "external")) {
          // decided before the path table and the hover entries: a folded occurrence leaves nothing in either
          const rule = target.kind === "external" ? "external" : fold.check === null ? fold.whole : fold.check(node);
          if (rule !== null) {
            c.tier.foldedByRule[rule] = (c.tier.foldedByRule[rule] ?? 0) + 1;
            target = { kind: "abstain", reason: "not-tier-a" };
          }
        }
        let index = 0;
        if (target.kind === "definition") {
          const idx = tableIndex(target.file);
          if (idx === null) target = { kind: "abstain", reason: "path-table-full" };
          else index = idx;
        }
        total++;
        if (hover !== null && (target.kind === "definition" || target.kind === "external")) {
          const h = target.header;
          if (h === null) hoverMissing++;
          else {
            let k = hoverIndex.get(h.text);
            if (k === undefined) {
              k = hoverStrings.length;
              hoverStrings.push(h.text);
              hoverIndex.set(h.text, k);
            }
            hoverEntries.push(line, col, k);
            if (h.truncated) hoverTruncated++;
          }
        }
        occ.push(line, col, end);
        if (target.kind === "definition") {
          answered++;
          if (fold !== null) servedHere++;
          if (target.multi) multi++;
          targets.push(index, target.line, target.col);
          flags.push(0);
        } else {
          targets.push(0, 0, 0);
          if (target.kind === "external") {
            external++;
            flags.push(FLAG_EXTERNAL);
          } else {
            abstained[target.reason] = (abstained[target.reason] ?? 0) + 1;
            flags.push(FLAG_ABSTAIN);
          }
        }
        prevLine = line;
        prevEnd = end;
      }
      continue;
    }
    if (isModuleSpecifier(node) && checker.getSymbolAtLocation(node) === undefined)
      unresolved[specifierKind(node.text, options)]++;
    const kids: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      kids.push(child);
    });
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i] as ts.Node);
  }

  let bytes: Uint8Array;
  try {
    bytes = encodeShard({
      paths,
      occ: Uint32Array.from(occ),
      targets: Uint32Array.from(targets),
      flags: Uint8Array.from(flags),
    });
  } catch {
    c.skipped["shard-invalid"] = (c.skipped["shard-invalid"] ?? 0) + 1;
    return null;
  }
  if (hover !== null && hoverEntries.length > 0) {
    const parts = hoverStrings.map((t) => encoder.encode(t));
    const offsets = new Uint32Array(parts.length + 1);
    parts.forEach((b, i) => {
      offsets[i + 1] = (offsets[i] as number) + b.length;
    });
    const strings = new Uint8Array(offsets[parts.length] as number);
    parts.forEach((b, i) => {
      strings.set(b, offsets[i] as number);
    });
    try {
      hover.set(key, encodeHoverShard({ path: key, entries: Uint32Array.from(hoverEntries), offsets, strings }));
      c.hover.shards++;
      c.hover.entries += hoverEntries.length / 3;
      c.hover.truncated += hoverTruncated;
      c.tier.hoverByFile.set(key, { entries: hoverEntries.length / 3, truncated: hoverTruncated });
    } catch {
      c.hover.shardsDropped++;
    }
  }
  c.hover.withoutHeader += hoverMissing;
  if (servedHere > 0) {
    c.tier.served += servedHere;
    c.tier.servedFiles.push(key);
  }
  c.indexed++;
  c.total += total;
  c.answered += answered;
  c.external += external;
  c.multi += multi;
  for (const [r, n] of Object.entries(abstained) as [AbstainReason, number][])
    c.abstained[r] = (c.abstained[r] ?? 0) + n;
  c.unresolved.package += unresolved.package;
  c.unresolved.relative += unresolved.relative;
  c.unresolved.paths += unresolved.paths;
  return bytes;
}

/**
 * Parse the libs and root files of a program before `ts.createProgram` asks for them (CIB-154). Parsing is most of a program build
 * (the DOM lib alone is about a third of a second on a laptop) and cannot be split inside `createProgram`; done here it yields
 * between files; true when a cancel ended it. A dry program over one root and empty stand-in sources tells which lib files and which parse options the real build will
 * use, so a staged file is only ever the one a fresh parse would have produced; a prediction that misses just costs the normal parse.
 */
function* stageSources(
  vfs: SnapshotVfs,
  rootNames: readonly string[],
  options: ts.CompilerOptions,
  stopped: () => boolean,
): Generator<void, boolean, boolean> {
  const first = rootNames[0];
  if (first === undefined) return false;
  const asked: { name: string; params: ts.CreateSourceFileOptions }[] = [];
  try {
    // one root, so the program loads its libs (a program with no roots loads none)
    ts.createProgram({
      rootNames: [first],
      options,
      host: {
        ...vfs.compilerHost,
        getSourceFile: (name, v) => {
          if (typeof v !== "object") return undefined;
          asked.push({ name, params: v });
          return ts.createSourceFile(name, "", v);
        },
      },
    });
  } catch {
    return false;
  }
  const params = asked[0]?.params;
  if (params === undefined) return false;
  const queue = asked.map((a) => a.name);
  const seen = new Set(queue);
  for (const root of rootNames) if (!seen.has(root)) queue.push(root);
  for (const name of queue) {
    if ((yield) && stopped()) return true;
    const sf = vfs.stage(name, params);
    if (sf === undefined || !name.startsWith(`${LIB_DIR}/`)) continue;
    // a lib file pulls in the libs it references, as the program will
    for (const ref of sf.libReferenceDirectives) {
      const lib = `${LIB_DIR}/lib.${ref.fileName.toLowerCase()}.d.ts`;
      if (!seen.has(lib)) {
        seen.add(lib);
        queue.push(lib);
      }
    }
  }
  return false;
}

/**
 * Index every TypeScript and JavaScript file of the snapshot. Deterministic: configs and files are processed in sorted order and
 * the same snapshot and libs give byte-identical shards. Synchronous: it never hands the event loop back (see `indexSnapshotYielding`).
 */
export function indexSnapshot(files: SnapshotBytes, options: IndexOptions): IndexOutcome {
  const steps = indexSteps(files, options);
  for (let step = steps.next(false); ; step = steps.next(false)) if (step.done) return step.value;
}

export type YieldOptions = {
  /** Milliseconds of work between two yields. Default `YIELD_SLICE_MS`; 0 yields at every checkpoint. */
  everyMs?: number;
  /** Monotonic millisecond clock for the slice; tests inject one. Defaults to `performance.now`. */
  clock?: Clock;
  /** Hands the event loop back for one macrotask. Default `yieldTurn`. */
  yieldFn?: () => Promise<void>;
  /** Filled while the build runs: yields done and the longest stretch of work between two checkpoints reached so far (ms). */
  stats?: { yields: number; maxSliceMs: number };
};

/**
 * `indexSnapshot` that yields to the event loop (one macrotask) whenever `everyMs` of work has gone by since the last yield, so a
 * message queued meanwhile (the offscreen `cancel`) is handled within about one slice plus the longest uninterruptible step (a
 * program build or one checker call). The outcome is identical to `indexSnapshot`'s: same generator, same order, same bytes.
 */
export async function indexSnapshotYielding(
  files: SnapshotBytes,
  options: IndexOptions,
  yieldOptions: YieldOptions = {},
): Promise<IndexOutcome> {
  const everyMs = yieldOptions.everyMs ?? YIELD_SLICE_MS;
  const clock = yieldOptions.clock ?? defaultClock;
  const yieldFn = yieldOptions.yieldFn ?? yieldTurn;
  const stats = yieldOptions.stats;
  const steps = indexSteps(files, options);
  let sliceStart = clock();
  let waited = false;
  for (let step = steps.next(false); ; step = steps.next(waited)) {
    if (step.done) return step.value;
    waited = false;
    const at = clock();
    if (stats !== undefined && at - sliceStart > stats.maxSliceMs) stats.maxSliceMs = at - sliceStart;
    if (at - sliceStart >= everyMs) {
      if (stats !== undefined) stats.yields++;
      await yieldFn();
      waited = true;
      sliceStart = clock();
    }
  }
}

/**
 * The build as a generator. Each `yield` is a checkpoint and is answered with whether the driver actually waited (gave the event loop
 * a turn): only then can a `cancel` have arrived meanwhile, so only then is the token read again. A driver that never waits
 * (`indexSnapshot`) therefore makes exactly the token and clock reads the build made before CIB-154.
 */
function* indexSteps(files: SnapshotBytes, options: IndexOptions): Generator<void, IndexOutcome, boolean> {
  let cancelled = false;
  let timedOut = false;
  const now = options.now ?? defaultClock;
  const budgetMillis = usableMillis(options.maxMillis, DEFAULT_PHASE_BUDGETS.indexBuildMillis);
  const startedAt = now();
  const cancel = (): boolean => {
    if (options.cancel?.isCancellationRequested()) cancelled = true;
    if (!timedOut && now() - startedAt > budgetMillis) timedOut = true;
    return cancelled || timedOut;
  };
  /** Token only (no time budget): the check a file makes after a yield, so the budget behaves as it did before yielding existed. */
  const tokenStop = (): boolean => {
    if (options.cancel?.isCancellationRequested()) cancelled = true;
    return cancelled;
  };
  const vfs = createSnapshotVfs(files, options.libFiles, cancel);
  let plan: ProjectPlan = { configs: [], owner: new Map(), inferred: [], inferredOptions: {}, configsDropped: 0 };
  let aborted = false;
  const c: Counters = {
    indexed: 0,
    skipped: { ...vfs.skipped },
    total: 0,
    answered: 0,
    external: 0,
    abstained: {},
    multi: 0,
    unresolved: { package: 0, relative: 0, paths: 0 },
    hover: { entries: 0, withoutHeader: 0, truncated: 0, shards: 0, shardsDropped: 0 },
    tier: { eligibleFiles: 0, served: 0, foldedByRule: {}, servedFiles: [], hoverByFile: new Map() },
  };
  const shards = new Map<string, Uint8Array>();
  const hoverShards = options.hover === true ? new Map<string, Uint8Array>() : null;
  const ownedBy = new Map<string, string[]>();
  let programsDropped = 0;
  let programsFailed = 0;
  const skip = (r: FileSkip, n = 1): void => {
    c.skipped[r] = (c.skipped[r] ?? 0) + n;
  };
  let foldOn = false;
  let pathIndex: PathIndex | null = null;
  let hopsTotal = 0;
  let variantsMax = 0;
  const skippedTotal = (): number => Object.values(c.skipped).reduce((a, b) => a + b, 0);
  /** Everything about the build that Tier A needs to hold, as far as it is known now (the end of the build re-checks it). */
  const gateOpen = (): boolean =>
    options.inputComplete === true &&
    !aborted &&
    !cancelled &&
    !timedOut &&
    plan.configsDropped === 0 &&
    programsDropped === 0 &&
    programsFailed === 0 &&
    skippedTotal() === 0;
  let handled = 0;
  let planned = 0;
  const report = (): void => {
    try {
      options.onProgress?.(handled, planned);
    } catch {
      // an observer must not change the build
    }
  };

  try {
    plan = planProjects(vfs, options.inferredLib, cancel);
    for (const [file, cfg] of [...plan.owner].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const list = ownedBy.get(cfg);
      if (list === undefined) ownedBy.set(cfg, [file]);
      else list.push(file);
    }
    // Tier A (CIB-94): with a partial config the build folds; only files of configs whose sole reasons are package `extends`
    // entries (at least one) are checked, the rest of the build abstains
    foldOn = options.foldPartial !== false && plan.configs.some((p) => p.partial);
    if (foldOn) pathIndex = new PathIndex(vfs.paths);
    const groups: {
      rootNames: string[];
      options: ts.CompilerOptions;
      owned: string[];
      /** Config path when this group may be Tier A checked. */
      tierConfig?: string;
    }[] = [];
    for (const cfg of plan.configs) {
      const owned = ownedBy.get(cfg.path) ?? [];
      const onlyPackageExtends =
        cfg.partialReasons.length > 0 && cfg.partialReasons.every((r) => r.startsWith("extends-not-relative:"));
      if (owned.length > 0)
        groups.push({
          rootNames: cfg.rootNames,
          options: cfg.options,
          owned,
          ...(onlyPackageExtends ? { tierConfig: cfg.path } : {}),
        });
    }
    if (plan.inferred.length > 0)
      groups.push({
        rootNames: plan.inferred.map((f) => `/${f}`),
        options: plan.inferredOptions,
        owned: plan.inferred,
      });

    for (const g of groups) planned += g.owned.length;
    outer: for (const [gi, g] of groups.entries()) {
      yield;
      if (cancel()) break;
      if (gi >= MAX_PROGRAMS) {
        programsDropped++;
        skip("program-limit", g.owned.length);
        handled += g.owned.length;
        continue;
      }
      let program: ts.Program;
      let checker: ts.TypeChecker;
      try {
        if (yield* stageSources(vfs, g.rootNames, g.options, tokenStop)) break;
        program = ts.createProgram({ rootNames: g.rootNames, options: g.options, host: vfs.compilerHost });
        vfs.clearStaged();
        checker = program.getTypeChecker();
      } catch {
        programsFailed++;
        skip("program-error", g.owned.length);
        handled += g.owned.length;
        continue;
      }
      const refused = vfs.refused();
      let tier: TierAContext | null = null;
      if (foldOn && g.tierConfig !== undefined && pathIndex !== null && gateOpen()) {
        const settings = variantSettings(g.options, ownOptionKeys(vfs.readText(g.tierConfig)));
        variantsMax = Math.max(variantsMax, settings.length);
        tier = createContext(vfs.compilerHost, pathIndex, cancel, settings);
      }
      for (const key of g.owned) {
        yield;
        if (cancel()) break outer;
        report();
        handled++;
        const sf = program.getSourceFile(`/${key}`);
        if (sf === undefined) {
          skip(
            refused.tooLarge.has(key)
              ? "too-large"
              : refused.parseError.has(key)
                ? "parse-error"
                : vfs.readText(key) === undefined
                  ? "not-utf8"
                  : "not-in-program",
          );
          continue;
        }
        let bytes: Uint8Array | null;
        try {
          let fold: Fold | null = null;
          if (foldOn) {
            const open = gateOpen();
            const live = tier !== null && open && isTsFamily(sf.fileName) ? tier : null;
            fold = live
              ? { check: (id) => tierBRule(checker, sf, id, live), whole: "ineligible-file" }
              : { check: null, whole: open ? "ineligible-file" : "build-gate" };
          }
          bytes = yield* indexFile(checker, sf, key, g.options, c, hoverShards, fold, tokenStop);
        } catch {
          skip("checker-error");
          continue;
        }
        if (bytes !== null) shards.set(key, bytes);
      }
      if (tier !== null) hopsTotal += tier.hops.size;
    }
  } catch {
    // Anything unexpected (a compiler bug, a stack overflow outside the guarded calls): keep what was built, flag it
    aborted = true;
  }

  if (!aborted && !cancelled && !timedOut) report();
  // The gate is only fully known now. A build that fails it serves nothing: shards written while it still looked open (before a
  // timeout, a skipped file or a dropped program) are rewritten as all-abstain, so no Tier A answer survives an ineligible build.
  const tierA = foldOn && !cancelled && gateOpen() && c.tier.eligibleFiles > 0;
  if (foldOn && !cancelled && !gateOpen() && c.tier.servedFiles.length > 0) demoteServed(shards, hoverShards, c);
  const skippedCount = skippedTotal();
  const abstainedCount = Object.values(c.abstained).reduce((a, b) => a + b, 0);
  const coverage: IndexCoverage = {
    files: { indexed: c.indexed, skipped: skippedCount, skippedByReason: c.skipped, inferred: plan.inferred.length },
    occurrences: {
      total: c.total,
      answered: c.answered,
      external: c.external,
      abstained: abstainedCount,
      abstainedByReason: c.abstained,
      multiDeclaration: c.multi,
    },
    unresolvedSpecifiers: c.unresolved,
    configs: plan.configs.map((p) => ({
      path: p.path,
      kind: p.kind,
      partial: p.partial,
      partialReasons: p.partialReasons,
      files: ownedBy.get(p.path)?.length ?? 0,
    })),
    limits: {
      configsDropped: plan.configsDropped,
      programsDropped,
      programsFailed,
      aborted,
      ...(timedOut ? { timedOut: true as const } : {}),
    },
    missingLibs: vfs.missingLibs(),
    cancelled,
    ...(foldOn
      ? {
          tierA: {
            eligibleFiles: c.tier.eligibleFiles,
            served: c.tier.served,
            folded: Object.values(c.tier.foldedByRule).reduce((a, b) => a + b, 0),
            foldedByRule: c.tier.foldedByRule,
            hops: hopsTotal,
            variantsMax,
          },
        }
      : {}),
    ...(hoverShards === null ? {} : { hover: c.hover }),
  };
  if (cancelled) return { status: "cancelled", coverage };
  const l = coverage.limits;
  const refused = coverage.configs.some((x) => x.partial); // any partial config: a publisher must not treat the index as complete
  const incomplete =
    aborted || timedOut || l.programsFailed > 0 || l.programsDropped > 0 || l.configsDropped > 0 || refused;
  const common = { shards, ...(hoverShards === null ? {} : { hoverShards }), coverage };
  return incomplete ? { status: "partial", ...common, tierA } : { status: "complete", ...common };
}

/** Rewrite every shard that holds a Tier A answer as all-abstain with no target, and take its counts and hover shard back. */
function demoteServed(shards: Map<string, Uint8Array>, hoverShards: Map<string, Uint8Array> | null, c: Counters): void {
  for (const key of c.tier.servedFiles) {
    const bytes = shards.get(key);
    const decoded = bytes === undefined ? null : decodeShard(bytes, key);
    if (decoded?.ok) {
      const n = decoded.shard.flags.length;
      try {
        shards.set(
          key,
          encodeShard({
            paths: [key],
            occ: decoded.shard.occ,
            targets: new Uint32Array(3 * n),
            flags: new Uint8Array(n).fill(FLAG_ABSTAIN),
          }),
        );
      } catch {
        shards.delete(key);
        c.skipped["shard-invalid"] = (c.skipped["shard-invalid"] ?? 0) + 1;
      }
    } else {
      shards.delete(key);
      c.skipped["shard-invalid"] = (c.skipped["shard-invalid"] ?? 0) + 1;
    }
    const h = c.tier.hoverByFile.get(key);
    if (hoverShards?.delete(key) && h !== undefined) {
      c.hover.shards--;
      c.hover.entries -= h.entries;
      c.hover.truncated -= h.truncated;
    }
  }
  c.abstained["not-tier-a"] = (c.abstained["not-tier-a"] ?? 0) + c.answered;
  c.tier.foldedByRule["build-gate"] = (c.tier.foldedByRule["build-gate"] ?? 0) + c.answered;
  c.answered = 0;
  c.multi = 0;
  c.tier.served = 0;
}
