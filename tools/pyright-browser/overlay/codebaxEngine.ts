// Pyright engine entry for CodeBax (CIB-22, ADR 0003 addendum; definitions and references CIB-75). Copied by build.ts to
// packages/pyright-internal/src/codebax/ in the pinned checkout and bundled by rspack.codebax.config.js; it replaces upstream
// worker.ts / BrowserFileSystem / browserConnection (no XHR, no fetch, no SharedArrayBuffer cancellation).
// It never launches a Python interpreter (NoAccessHost) and reads only the snapshot and typeshed stdlib it is given.
// Cancellation is not handled here: the host terminates the worker, so CancellationToken.None is passed.
//
// Navigation is built on Pyright's own providers (DefinitionProvider, ReferencesProvider) and parse-tree walker, imported by name: no
// numeric enum value and no private parse-tree field is used. Every path Pyright reports is classified by ./paths (pure, unit-tested):
// only a path strictly under /repo that is a key of the snapshot is ever returned as a repository location.
import { CancellationToken } from "vscode-languageserver";

import { getInfoReader } from "../analyzer/analyzerNodeInfo";
import { CacheManager } from "../analyzer/cacheManager";
import {
  DeclarationType,
  isAliasDeclaration,
  isClassDeclaration,
  isUnresolvedAliasDeclaration,
} from "../analyzer/declaration";
import { ImportResolver } from "../analyzer/importResolver";
import * as ParseTreeUtils from "../analyzer/parseTreeUtils";
import { ParseTreeWalker } from "../analyzer/parseTreeWalker";
import { Program } from "../analyzer/program";
import type { CaseSensitivityDetector } from "../common/caseSensitivityDetector";
import { ConfigOptions } from "../common/configOptions";
import { NullConsole } from "../common/console";
import type { ProgramView } from "../common/extensibility";
import { NoAccessHost } from "../common/host";
import { convertOffsetToPosition, convertPositionToOffset } from "../common/positionUtils";
import { createServiceProvider } from "../common/serviceProviderExtensions";
import { Uri } from "../common/uri/uri";
import { DefinitionProvider } from "../languageService/definitionProvider";
import { ReferencesProvider } from "../languageService/referencesProvider";
import { type NameNode, type ParseNode, ParseNodeType } from "../parser/parseNodes";
import { PyrightFileSystem } from "../pyrightFileSystem";
import {
  classifyLocation,
  classifyPath,
  isSnapshotKey,
  type NavLocation,
  type NavReference,
  type NavTarget,
  repoPathOf,
  toNavReferences,
  toNavTarget,
  toPyrightPosition,
  validateSnapshotKeys,
} from "./paths";
import { REPO_ROOT, SnapshotFileSystem, TYPESHED_ROOT } from "./snapshotFileSystem";

const caseSensitive: CaseSensitivityDetector = { isCaseSensitive: () => true };

export interface CodebaxEngineInput {
  /** Snapshot key -> text, served read-only under `/repo`. Every key must be a valid snapshot key (see `isSnapshotKey`). */
  repo: ReadonlyMap<string, string>;
  /** Path relative to typeshed `stdlib` (including `VERSIONS`) -> text, served under `/typeshed/stdlib`. */
  stdlib: ReadonlyMap<string, string>;
}

export interface CodebaxFileResult {
  /** Snapshot key; always a key of the input snapshot (typeshed and other non-snapshot files are never listed). */
  path: string;
  diagnosticCount: number;
}

/** 1-based line, 0-based UTF-16 column (ADR 0004). */
export interface CodebaxPosition {
  line: number;
  col: number;
}

export type CodebaxLookupFailure = "invalid-path" | "not-in-snapshot" | "bad-position";

export type CodebaxDefinitions =
  | {
      ok: true;
      /** Every declaration Pyright found, classified; `repo` entries are the only navigable ones. */
      locations: NavLocation[];
      /** The product target for the occurrence (ADR 0004: constructor to class, aliases resolved through, unresolved import abstains). */
      target: NavTarget;
    }
  | { ok: false; reason: CodebaxLookupFailure };

/** One identifier occurrence, shaped like the product's `PyOccurrence`: 1-based line, UTF-16 columns `[start, end)`. */
export interface CodebaxOccurrence {
  line: number;
  start: number;
  end: number;
  target: NavTarget;
}

export type CodebaxReferences =
  | {
      ok: true;
      /** Usages of the symbol at the position, in snapshot files only, sorted; the declaration itself is excluded. */
      references: NavReference[];
      /** Pyright results that were not snapshot locations (external, malformed, multi-line); non-zero means the list is not the whole answer. */
      dropped: number;
      /** False when the position is not on a symbol Pyright can search for. */
      found: boolean;
    }
  | { ok: false; reason: CodebaxLookupFailure };

export interface CodebaxEngine {
  readonly program: Program;
  /** Parses and checks every `.py`/`.pyi` file of the snapshot; synchronous and not interruptible. */
  analyze(): CodebaxFileResult[];
  /** Definitions of the name or string at `position` in snapshot file `path`. Aliases are resolved through to the original declaration. */
  definitions(path: string, position: CodebaxPosition): CodebaxDefinitions;
  /** Every identifier occurrence of the file with its target, sorted by (line, start): the per-occurrence input of `PyEngine.analyzeFile`. */
  occurrences(path: string): CodebaxOccurrence[];
  /** Usages of the symbol at `position`, across the snapshot. */
  references(path: string, position: CodebaxPosition): CodebaxReferences;
}

class NameCollector extends ParseTreeWalker {
  readonly names: NameNode[] = [];

  override visitName(node: NameNode): boolean {
    this.names.push(node);
    return true;
  }
}

/** True for `C` in `C(...)` and for `m` in `x.m(...)`: the name whose resolution is a constructor call when it is a class. */
function isCallee(node: NameNode): boolean {
  const parent = node.parent;
  if (parent === undefined) return false;
  if (parent.nodeType === ParseNodeType.Call) return parent.d.leftExpr === node;
  if (parent.nodeType === ParseNodeType.MemberAccess && parent.d.member === node) {
    const call = parent.parent;
    return call !== undefined && call.nodeType === ParseNodeType.Call && call.d.leftExpr === parent;
  }
  return false;
}

export function createCodebaxEngine(input: CodebaxEngineInput): CodebaxEngine {
  // Per-snapshot validation: every key valid (a superset of the extractor's isSafePath) and no two keys differing only by case.
  const bad = validateSnapshotKeys(input.repo.keys());
  if (bad !== undefined) throw new RangeError(`invalid snapshot (${bad.reason}): ${JSON.stringify(bad.key)}`);
  const fileSystem = new SnapshotFileSystem(input.repo, input.stdlib, (p) => Uri.file(p, caseSensitive));
  const logger = new NullConsole();
  const services = createServiceProvider(new PyrightFileSystem(fileSystem), caseSensitive, logger, new CacheManager());
  const host = new NoAccessHost();

  const configOptions = new ConfigOptions(Uri.file(REPO_ROOT, caseSensitive));
  configOptions.typeshedPath = Uri.file(TYPESHED_ROOT, caseSensitive);
  configOptions.checkOnlyOpenFiles = false;
  configOptions.ensureDefaultPythonVersion(host, logger);
  configOptions.ensureDefaultPythonPlatform(host, logger);

  const program = new Program(new ImportResolver(services, configOptions, host), configOptions, services);
  const has = (key: string): boolean => input.repo.has(key);
  let tracked = false;
  const track = (): void => {
    if (tracked) return;
    const keys = [...input.repo.keys()].filter((k) => /\.pyi?$/.test(k)).sort();
    program.setTrackedFiles(keys.map((k) => Uri.file(repoPathOf(k), caseSensitive)));
    tracked = true;
  };
  const fileUriOf = (path: string): Uri | CodebaxLookupFailure => {
    if (!isSnapshotKey(path)) return "invalid-path";
    if (!has(path) || !/\.pyi?$/.test(path)) return "not-in-snapshot";
    return Uri.file(repoPathOf(path), caseSensitive);
  };

  /** Locations of one name or string node, classified, plus the facts the target folding needs. */
  const resolveNode = (
    p: ProgramView,
    uri: Uri,
    node: ParseNode,
    offset: number,
  ): { locations: NavLocation[]; target: NavTarget } => {
    const ev = p.evaluator;
    if (ev === undefined) throw new Error("the type evaluator is not available");
    const mapper = p.getSourceMapper(uri, CancellationToken.None);
    const defs = DefinitionProvider.getDefinitionsForNode(mapper, ev, node, offset, CancellationToken.None) ?? [];

    let unresolvedImport = false;
    let classOnly = false;
    let constructorCall = false;
    if (node.nodeType === ParseNodeType.Name) {
      constructorCall = isCallee(node);
      const decls = ev.getDeclInfoForNameNode(node)?.decls ?? [];
      const resolved = decls.map((d) =>
        ev.resolveAliasDeclaration(d, /* resolveLocalNames */ true, { allowExternallyHiddenAccess: true }),
      );
      unresolvedImport = decls.some((d, i) => {
        const r = resolved[i];
        return (
          isAliasDeclaration(d) &&
          (r === undefined || (r.type === DeclarationType.Alias && (r.isUnresolved || isUnresolvedAliasDeclaration(r))))
        );
      });
      classOnly = resolved.length > 0 && resolved.every((r) => r !== undefined && isClassDeclaration(r));
    }
    const locations = defs.map((d) =>
      classifyLocation(
        {
          scheme: d.uri.scheme,
          path: d.uri.getPath(),
          line: d.range.start.line,
          character: d.range.start.character,
          isClass: classOnly,
        },
        has,
      ),
    );
    return { locations, target: toNavTarget(locations, { constructorCall, unresolvedImport }) };
  };

  return {
    program,
    analyze() {
      track();
      program.analyze(undefined, CancellationToken.None);
      const out: CodebaxFileResult[] = [];
      for (const d of program.getDiagnostics(configOptions, /* reportDeltasOnly */ false)) {
        if (d.fileUri.scheme !== "file") continue;
        const c = classifyPath(d.fileUri.getPath());
        if (c.kind === "repo" && has(c.key)) out.push({ path: c.key, diagnosticCount: d.diagnostics.length });
      }
      return out;
    },
    definitions(path, position) {
      const uri = fileUriOf(path);
      if (typeof uri === "string") return { ok: false, reason: uri };
      const pos = toPyrightPosition(position.line, position.col);
      if (pos === undefined) return { ok: false, reason: "bad-position" };
      track();
      return program.run((p): CodebaxDefinitions => {
        const parse = p.getParseResults(uri);
        if (parse === undefined) return { ok: false, reason: "not-in-snapshot" };
        const lines = parse.tokenizerOutput.lines;
        if (pos.line >= lines.count || pos.character > lines.getItemAt(pos.line).length)
          return { ok: false, reason: "bad-position" };
        const offset = convertPositionToOffset(pos, lines);
        const node =
          offset === undefined
            ? undefined
            : ParseTreeUtils.findNodeByOffset(parse.parserOutput.parseTree, offset, getInfoReader(p));
        if (
          offset === undefined ||
          node === undefined ||
          (node.nodeType !== ParseNodeType.Name && node.nodeType !== ParseNodeType.String)
        ) {
          return { ok: true, locations: [], target: { kind: "abstain", reason: "no-symbol" } };
        }
        return { ok: true, ...resolveNode(p, uri, node, offset) };
      }, CancellationToken.None);
    },
    occurrences(path) {
      const uri = fileUriOf(path);
      if (typeof uri === "string") throw new RangeError(`cannot index ${JSON.stringify(path)}: ${uri}`);
      track();
      return program.run((p) => {
        const parse = p.getParseResults(uri);
        if (parse === undefined) throw new RangeError(`cannot index ${JSON.stringify(path)}: not-in-snapshot`);
        const collector = new NameCollector();
        collector.walk(parse.parserOutput.parseTree);
        const out: CodebaxOccurrence[] = [];
        for (const node of collector.names) {
          const start = convertOffsetToPosition(node.start, parse.tokenizerOutput.lines);
          const end = convertOffsetToPosition(node.start + node.length, parse.tokenizerOutput.lines);
          if (start.line !== end.line) continue; // an identifier never spans lines; skip rather than invent a range
          out.push({
            line: start.line + 1,
            start: start.character,
            end: end.character,
            target: resolveNode(p, uri, node, node.start).target,
          });
        }
        return out.sort((a, b) => a.line - b.line || a.start - b.start);
      }, CancellationToken.None);
    },
    references(path, position) {
      const uri = fileUriOf(path);
      if (typeof uri === "string") return { ok: false, reason: uri };
      const pos = toPyrightPosition(position.line, position.col);
      if (pos === undefined) return { ok: false, reason: "bad-position" };
      track();
      return program.run((p): CodebaxReferences => {
        const parse = p.getParseResults(uri);
        if (parse === undefined) return { ok: false, reason: "not-in-snapshot" };
        const lines = parse.tokenizerOutput.lines;
        if (pos.line >= lines.count || pos.character > lines.getItemAt(pos.line).length)
          return { ok: false, reason: "bad-position" };
        // The converter keeps the URI scheme out of the string: anything that is not a file URI becomes "" and is dropped by toNavReferences.
        const found = new ReferencesProvider(p, CancellationToken.None, undefined, (_fs, range) => ({
          uri: range.uri.scheme === "file" ? range.uri.getPath() : "",
          range: range.range,
        })).reportReferences(uri, pos, /* includeDeclaration */ false);
        const { references, dropped } = toNavReferences(
          (found ?? []).map((l) => ({ scheme: "file", path: l.uri, start: l.range.start, end: l.range.end })),
          has,
        );
        return { ok: true, references, dropped, found: found !== undefined };
      }, CancellationToken.None);
    },
  };
}
