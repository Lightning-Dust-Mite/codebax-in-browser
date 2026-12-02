// usage: TS_MODULE_DIR=<dir containing node_modules/typescript (5.x)> node ts_facts.ts <root> <files.json>
// Analyzer-independent TypeScript facts for corpus sampling (docs/corpus/SAMPLING-PLAN.md slice 3): definitions from the
// syntax tree and candidate sites from identifier tokens. Parse only: no program, no checker, no language service.
// Text is normalised like Python's universal newlines (CRLF and lone CR become LF) and lines/columns are computed from LF
// offsets here, never from the parser's own line helper, so columns agree with `score.resolve`: 0-based Unicode code
// points, `nth` = index among the name-matching runs of the raw line. Source is parsed, never executed.
// Sites/declarations that cannot be expressed that way (identifiers written with unicode escapes, or a token the line index
// cannot place) are skipped and counted in `skipped`; they never abort the file.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export interface Decl {
  sym_id: string;
  name: string;
  kind: string;
  file: string;
  line: number;
  col_cp: number;
  /** "module", or the [first, last] line span of the enclosing function or (for variables) block. */
  scope: "module" | [number, number];
  flags: string[];
}
export interface Site {
  file: string;
  line: number;
  col_cp: number;
  nth: number;
  token: string;
  kind: "ident" | "attr" | "import_spec" | "export_spec";
}
export interface Skipped {
  escaped_identifiers: number;
  unplaceable: number;
}
/** One imported or re-exported name: `local` is the name bound in this file, `orig` the name exported by `module` (`"default"` for
 * a default import, `"*"` for `export * from`, `null` for `import * as ns` / `export * as ns from`, which need no alias closure). */
export interface TsImport {
  file: string;
  line: number;
  col_cp: number;
  local: string;
  orig: string | null;
  module: string;
}
export interface FileFacts {
  decls: Decl[];
  sites: Site[];
  imports: TsImport[];
  parse_ok: boolean;
  skipped: Skipped;
}

// The subset of the `typescript` API used here. Loaded dynamically: the repository pins no TypeScript 5.x.
export interface TsNode {
  kind: number;
  end: number;
  parent: TsNode;
  name?: TsNode;
  body?: TsNode;
  right?: TsNode;
  modifiers?: readonly TsNode[];
  flags?: number;
  text?: string;
  moduleSpecifier?: TsNode;
  expression?: TsNode;
  isExportEquals?: boolean;
  importClause?: TsNode;
  namedBindings?: TsNode;
  exportClause?: TsNode;
  elements?: readonly TsNode[];
  propertyName?: TsNode;
  getStart(sf: TsSourceFile): number;
}
export interface TsSourceFile extends TsNode {
  text: string;
  parseDiagnostics?: readonly unknown[];
}
export interface TsApi {
  version: string;
  ScriptTarget: { Latest: number };
  SyntaxKind: Record<string, number>;
  NodeFlags: Record<string, number>;
  createSourceFile(name: string, text: string, target: number, setParents: boolean, kind?: number): TsSourceFile;
  forEachChild(node: TsNode, cb: (n: TsNode) => void): void;
  ScriptKind: Record<string, number>;
}

const DECL_KINDS: Record<string, string> = {
  FunctionDeclaration: "function",
  FunctionExpression: "function",
  ClassDeclaration: "class",
  ClassExpression: "class",
  MethodDeclaration: "method",
  GetAccessor: "method",
  SetAccessor: "method",
  PropertyDeclaration: "property",
  PropertySignature: "property",
  MethodSignature: "method",
  PropertyAssignment: "object_property",
  ShorthandPropertyAssignment: "object_property",
  VariableDeclaration: "variable",
  BindingElement: "variable",
  Parameter: "parameter",
  InterfaceDeclaration: "interface",
  TypeAliasDeclaration: "type",
  EnumDeclaration: "enum",
  EnumMember: "enum_member",
  ModuleDeclaration: "namespace",
  TypeParameter: "type_parameter",
  ImportClause: "import",
  ImportSpecifier: "import",
  NamespaceImport: "import",
  NamespaceExport: "reexport",
  ImportEqualsDeclaration: "import",
};
const FUNCTION_LIKE = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunction",
  "MethodDeclaration",
  "Constructor",
  "GetAccessor",
  "SetAccessor",
  "ClassStaticBlockDeclaration",
]);
// Variables declared directly inside these are block-local even without an enclosing function.
const BLOCK_LIKE = new Set(["Block", "CaseBlock", "ForStatement", "ForInStatement", "ForOfStatement", "CatchClause"]);
// Parameters of these are part of a TYPE (they bind nothing and have no references).
const TYPE_LEVEL_PARENTS = new Set([
  "FunctionType",
  "ConstructorType",
  "CallSignature",
  "ConstructSignature",
  "MethodSignature",
  "IndexSignature",
]);
const IMPORT_LIKE = new Set([
  "ImportClause",
  "NamespaceImport",
  "ImportSpecifier",
  "ImportEqualsDeclaration",
  "NamespaceExport",
]);
const NAME_RUN = /[\p{L}\p{N}_$]+/gu;
const WORD_CHAR = /[\p{L}\p{N}_$]/u;
const ASTRAL = /[\u{10000}-\u{10FFFF}]/u;

interface LineInfo {
  text: string;
  /** cp[i] = number of code points before UTF-16 index i; undefined for ASCII lines (identity). */
  cp: Int32Array | undefined;
  index: Map<string, number[]>;
  astral: boolean;
}

function buildLine(text: string): LineInfo {
  let cp: Int32Array | undefined;
  if (/[\u0080-\uffff]/.test(text)) {
    cp = new Int32Array(text.length + 1);
    for (let i = 0; i < text.length; i++) {
      const unit = text.charCodeAt(i);
      const low = unit >= 0xdc00 && unit <= 0xdfff;
      const prevHigh = i > 0 && text.charCodeAt(i - 1) >= 0xd800 && text.charCodeAt(i - 1) <= 0xdbff;
      cp[i + 1] = (cp[i] ?? 0) + (low && prevHigh ? 0 : 1);
    }
  }
  const index = new Map<string, number[]>();
  for (const m of text.matchAll(NAME_RUN)) {
    const col = cp ? (cp[m.index] ?? m.index) : m.index;
    const list = index.get(m[0]);
    if (list) list.push(col);
    else index.set(m[0], [col]);
    // A private name `#x` is one token for score.resolve: `#` not preceded by a word character, then the run.
    if (m.index > 0 && text[m.index - 1] === "#" && (m.index === 1 || !WORD_CHAR.test(text[m.index - 2] ?? ""))) {
      const key = `#${m[0]}`;
      const hashCol = cp ? (cp[m.index - 1] ?? m.index - 1) : m.index - 1;
      const priv = index.get(key);
      if (priv) priv.push(hashCol);
      else index.set(key, [hashCol]);
    }
  }
  return { text, cp, index, astral: ASTRAL.test(text) };
}

/** Python's universal newlines: CRLF and lone CR become LF. */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

function scriptKindFor(ts: TsApi, file: string): number | undefined {
  return file.endsWith(".tsx") ? ts.ScriptKind["TSX"] : ts.ScriptKind["TS"];
}

/** Facts for one file. `ts` is injected so the logic is testable without a TypeScript install. */
export function tsFileFacts(ts: TsApi, file: string, rawText: string): FileFacts {
  const text = normalizeNewlines(rawText);
  const kindsByNumber = new Map<number, string>();
  for (const [name, num] of Object.entries(ts.SyntaxKind)) if (!kindsByNumber.has(num)) kindsByNumber.set(num, name);
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindFor(ts, file));
  const lines = text.split("\n");
  const lineStarts: number[] = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const infos = new Map<number, LineInfo>();
  const decls: Decl[] = [];
  const sites: Site[] = [];
  const imports: TsImport[] = [];
  const skipped: Skipped = { escaped_identifiers: 0, unplaceable: 0 };
  const fileAmbient = /\.d\.[mc]?ts$/.test(file);

  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((lineStarts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const info = (line: number): LineInfo => {
    let li = infos.get(line);
    if (li === undefined) {
      li = buildLine(lines[line] ?? "");
      infos.set(line, li);
    }
    return li;
  };
  const kindName = (n: TsNode): string => kindsByNumber.get(n.kind) ?? "";
  const isName = (n: TsNode | undefined): n is TsNode =>
    n !== undefined && ["Identifier", "PrivateIdentifier"].includes(kindName(n)) && (n.text ?? "") !== ""; // parser-made missing names have empty text

  /** Place a name node; null (and a counter) when its spelling is escaped or the line index cannot place it. */
  const place = (
    node: TsNode,
  ): { token: string; line: number; col_cp: number; nth: number; astral: boolean } | null => {
    const token = node.text ?? "";
    const start = node.getStart(sf);
    if (text.slice(start, node.end) !== token) {
      skipped.escaped_identifiers++;
      return null;
    }
    const line = lineOf(start);
    const li = info(line);
    const u16 = start - (lineStarts[line] ?? 0);
    const col = li.cp ? (li.cp[u16] ?? u16) : u16;
    const nth = li.index.get(token)?.indexOf(col) ?? -1;
    if (nth < 0) {
      skipped.unplaceable++;
      return null;
    }
    return { token, line: line + 1, col_cp: col, nth, astral: li.astral };
  };

  const isAmbient = (n: TsNode): boolean => {
    if (fileAmbient) return true;
    for (let cur: TsNode | undefined = n; cur !== undefined; cur = cur.parent) {
      if ((cur.modifiers ?? []).some((m) => kindName(m) === "DeclareKeyword")) return true;
    }
    return false;
  };
  const hasHeritage = (n: TsNode): boolean => {
    let found = false;
    ts.forEachChild(n, (c) => {
      if (kindName(c) === "HeritageClause") found = true;
    });
    return found;
  };

  const spanOf = (n: TsNode): [number, number] => [
    lineOf(n.getStart(sf)) + 1,
    lineOf(Math.max(n.getStart(sf), n.end - 1)) + 1,
  ];
  /** Scope of a declaration: nearest enclosing function (its own name is scoped outside it), else, for variables, the
   * nearest block-like statement; otherwise the module. A parameter belongs to its own function. */
  /** `var` declarations are function-scoped (hoisted out of blocks); `let`/`const` are block-scoped. */
  const isVarDeclaration = (owner: TsNode): boolean => {
    for (let cur: TsNode | undefined = owner.parent; cur !== undefined; cur = cur.parent) {
      if (kindName(cur) === "VariableDeclarationList") {
        const blockScoped = (ts.NodeFlags["Let"] ?? 1) | (ts.NodeFlags["Const"] ?? 2);
        return ((cur.flags ?? 0) & blockScoped) === 0;
      }
      if (
        !["BindingElement", "ObjectBindingPattern", "ArrayBindingPattern", "VariableDeclaration"].includes(
          kindName(cur),
        )
      )
        return false;
    }
    return false;
  };
  const scopeOf = (owner: TsNode, kind: string): "module" | [number, number] => {
    const blockScoped = kind === "variable" && !isVarDeclaration(owner);
    for (let cur: TsNode | undefined = owner.parent; cur !== undefined; cur = cur.parent) {
      const k = kindName(cur);
      if (FUNCTION_LIKE.has(k)) return spanOf(cur);
      if (blockScoped && BLOCK_LIKE.has(k)) return spanOf(cur);
    }
    return "module";
  };
  const addDecl = (owner: TsNode, nameNode: TsNode, kind: string): void => {
    const p = place(nameNode);
    if (p === null) return;
    const flags = new Set<string>();
    const ownerKind = kindName(owner);
    const mods = (owner.modifiers ?? []).map(kindName);
    if (mods.includes("Decorator")) flags.add("decorated");
    if (mods.includes("ExportKeyword")) flags.add("exported");
    if (mods.includes("ExportKeyword") && mods.includes("DefaultKeyword")) flags.add("default_export");
    if (mods.includes("PrivateKeyword") || kindName(nameNode) === "PrivateIdentifier") flags.add("private");
    if (mods.includes("AbstractKeyword")) flags.add("abstract");
    const ambient = isAmbient(owner);
    if (ambient) flags.add("ambient");
    if (
      ["FunctionDeclaration", "MethodDeclaration"].includes(ownerKind) &&
      owner.body === undefined &&
      !ambient &&
      !mods.includes("AbstractKeyword")
    ) {
      flags.add("overload");
    }
    if (ownerKind === "ClassDeclaration" || ownerKind === "InterfaceDeclaration")
      flags.add(hasHeritage(owner) ? "has_bases" : "no_bases");
    if (
      ownerKind === "Parameter" &&
      mods.some((m) => ["PublicKeyword", "PrivateKeyword", "ProtectedKeyword", "ReadonlyKeyword"].includes(m))
    ) {
      flags.add("parameter_property");
    }
    // An `export` inside a namespace nested in a function is reachable as `ns.member` from outside that function.
    for (let cur: TsNode | undefined = owner.parent; cur !== undefined; cur = cur.parent) {
      const k = kindName(cur);
      if (k === "ModuleBlock") {
        flags.add("namespace_member");
        break;
      }
      if (FUNCTION_LIKE.has(k)) break;
    }
    if (ownerKind === "BindingElement") {
      let cur: TsNode | undefined = owner.parent;
      while (
        cur !== undefined &&
        ["BindingElement", "ObjectBindingPattern", "ArrayBindingPattern"].includes(kindName(cur))
      )
        cur = cur.parent;
      // `function f({ title }) {}` is named at call sites (`f({ title: 1 })`) outside the function span.
      if (cur !== undefined && kindName(cur) === "Parameter") flags.add("parameter_binding");
    }
    if (ownerKind === "Parameter" && TYPE_LEVEL_PARENTS.has(kindName(owner.parent))) flags.add("type_level");
    // Parameters (including destructured ones) of a declaration with no body (overload signature, `declare`, abstract) bind
    // nothing that can be referenced.
    let paramNode: TsNode | undefined = owner;
    while (
      paramNode !== undefined &&
      ["BindingElement", "ObjectBindingPattern", "ArrayBindingPattern"].includes(kindName(paramNode))
    )
      paramNode = paramNode.parent;
    if (
      paramNode !== undefined &&
      kindName(paramNode) === "Parameter" &&
      ["FunctionDeclaration", "MethodDeclaration", "Constructor", "GetAccessor", "SetAccessor"].includes(
        kindName(paramNode.parent),
      ) &&
      paramNode.parent.body === undefined
    ) {
      flags.add("bodyless_parameter");
    }
    if (p.astral) flags.add("nonbmp_line");
    decls.push({
      sym_id: `${file}:${String(p.line)}:${String(p.col_cp)}:${p.token}`,
      name: p.token,
      kind,
      file,
      line: p.line,
      col_cp: p.col_cp,
      scope: scopeOf(owner, kind),
      flags: [...flags].sort(),
    });
  };

  const addImport = (local: TsNode | undefined, orig: string | null, spec: string, localName?: string): void => {
    if (local === undefined) return;
    const p = place(local);
    if (p === null) return;
    imports.push({ file, line: p.line, col_cp: p.col_cp, local: localName ?? p.token, orig, module: spec });
  };
  /** `./<this file without its extension>`: a local export alias is recorded as an import of the file from itself. */
  const selfSpec = "./" + (file.split("/").pop() ?? file).replace(/\.(d\.)?[mc]?[tj]sx?$/, "");
  const collectLocalExports = (node: TsNode, name: string): void => {
    // `export { b as e }` and `export { a as default }` (no module), and `export default X` for an identifier X
    if (
      name === "ExportAssignment" &&
      node.isExportEquals !== true &&
      node.expression !== undefined &&
      isName(node.expression)
    ) {
      const p = place(node.expression);
      if (p !== null)
        imports.push({ file, line: p.line, col_cp: p.col_cp, local: "default", orig: p.token, module: selfSpec });
    } else if (
      name === "ExportDeclaration" &&
      node.moduleSpecifier === undefined &&
      node.exportClause?.elements !== undefined
    ) {
      for (const el of node.exportClause.elements) {
        const orig = el.propertyName ?? el.name;
        if (
          el.name !== undefined &&
          el.name.text !== undefined &&
          orig?.text !== undefined &&
          el.name.text !== orig.text
        ) {
          const p = place(el.name);
          if (p !== null)
            imports.push({
              file,
              line: p.line,
              col_cp: p.col_cp,
              local: el.name.text,
              orig: orig.text,
              module: selfSpec,
            });
        }
      }
    }
  };
  const collectImports = (node: TsNode, name: string): void => {
    const spec = node.moduleSpecifier;
    if (spec === undefined || kindName(spec) !== "StringLiteral" || spec.text === undefined) return;
    if (name === "ImportDeclaration" && node.importClause !== undefined) {
      const clause = node.importClause;
      addImport(clause.name, "default", spec.text);
      const bindings = clause.namedBindings;
      if (bindings !== undefined && kindName(bindings) === "NamespaceImport") addImport(bindings.name, null, spec.text);
      else if (bindings?.elements !== undefined) {
        for (const el of bindings.elements) {
          const exported = el.propertyName ?? el.name;
          if (el.name !== undefined && exported?.text !== undefined) addImport(el.name, exported.text, spec.text);
        }
      }
    } else if (name === "ExportDeclaration") {
      const clause = node.exportClause;
      if (clause === undefined) {
        // `export * from "m"` has no name token to place: record its line only (column 0), the graph does not use positions
        imports.push({
          file,
          line: lineOf(node.getStart(sf)) + 1,
          col_cp: 0,
          local: "*",
          orig: "*",
          module: spec.text,
        });
      } else if (kindName(clause) === "NamespaceExport") addImport(clause.name, null, spec.text);
      else if (clause.elements !== undefined) {
        for (const el of clause.elements) {
          const exported = el.propertyName ?? el.name;
          if (el.name !== undefined && exported?.text !== undefined) addImport(el.name, exported.text, spec.text);
        }
      }
    }
  };

  const visit = (node: TsNode): void => {
    const name = kindName(node);
    if (name === "ImportDeclaration" || name === "ExportDeclaration") collectImports(node, name);
    if (name === "ExportAssignment" || name === "ExportDeclaration") collectLocalExports(node, name);
    const declKind = DECL_KINDS[name];
    if (declKind !== undefined && isName(node.name)) {
      addDecl(node, node.name, IMPORT_LIKE.has(name) ? declKind : name === "ClassExpression" ? "class" : declKind);
    }
    if (isName(node)) {
      const parentKind = kindName(node.parent);
      const p = place(node);
      if (p !== null) {
        let kind: Site["kind"] = "ident";
        if (
          (parentKind === "PropertyAccessExpression" && node.parent.name === node) ||
          (parentKind === "QualifiedName" && node.parent.right === node)
        ) {
          kind = "attr";
        } else if (parentKind === "ImportSpecifier") kind = "import_spec";
        else if (parentKind === "ExportSpecifier") kind = "export_spec";
        sites.push({ file, line: p.line, col_cp: p.col_cp, nth: p.nth, token: p.token, kind });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  sites.sort((a, b) => a.line - b.line || a.col_cp - b.col_cp);
  return { decls, sites, imports, parse_ok: (sf.parseDiagnostics ?? []).length === 0, skipped };
}

function main(): void {
  const [root, filesJson] = process.argv.slice(2);
  const tsDir = process.env["TS_MODULE_DIR"];
  if (root === undefined || filesJson === undefined || tsDir === undefined) {
    console.error("usage: TS_MODULE_DIR=<dir> node ts_facts.ts <root> <files.json>");
    process.exit(2);
  }
  const ts = createRequire(path.join(tsDir, "noop.js"))("typescript") as TsApi;
  const files = JSON.parse(fs.readFileSync(filesJson, "utf8")) as string[];
  const out = {
    tsVersion: ts.version,
    decls: [] as Decl[],
    sites: [] as Site[],
    imports: [] as TsImport[],
    unparsed: [] as string[],
    parse_errors: [] as string[],
    skipped: { escaped_identifiers: 0, unplaceable: 0 },
  };
  for (const rel of files) {
    try {
      const facts = tsFileFacts(ts, rel, fs.readFileSync(path.join(root, rel), "utf8"));
      for (const d of facts.decls) out.decls.push(d); // not push(...array): spreading a huge array overflows the stack
      for (const s of facts.sites) out.sites.push(s);
      for (const i of facts.imports) out.imports.push(i);
      out.skipped.escaped_identifiers += facts.skipped.escaped_identifiers;
      out.skipped.unplaceable += facts.skipped.unplaceable;
      if (!facts.parse_ok) out.parse_errors.push(rel);
    } catch {
      out.unparsed.push(rel);
    }
  }
  console.log(JSON.stringify(out));
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(fs.realpathSync(entry)).href) main();
