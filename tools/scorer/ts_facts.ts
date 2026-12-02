// usage: TS_MODULE_DIR=<dir containing node_modules/typescript (5.x)> node ts_facts.ts <root> <files.json>
// Analyzer-independent TypeScript facts for corpus sampling (docs/corpus/SAMPLING-PLAN.md slice 3): definitions from the
// syntax tree and candidate sites from identifier tokens. Parse only: no program, no type checker, no language service.
// Columns are 0-based Unicode code points and `nth` is the index among the name-matching tokens of the raw line, as in
// score.resolve. Source is parsed, never executed.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { cpCol, tokenColumns } from "./pos.ts";

export interface Decl {
  sym_id: string;
  name: string;
  kind: string;
  file: string;
  line: number;
  col_cp: number;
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
export interface FileFacts {
  decls: Decl[];
  sites: Site[];
  parse_ok: boolean;
}

// The subset of the `typescript` API used here. Loaded dynamically: the repository pins no TypeScript 5.x.
export interface TsNode {
  kind: number;
  parent: TsNode;
  name?: TsNode;
  body?: TsNode;
  modifiers?: readonly TsNode[];
  propertyName?: TsNode;
  text?: string;
  escapedText?: string;
  getStart(sf: TsSourceFile): number;
}
export interface TsSourceFile extends TsNode {
  text: string;
  parseDiagnostics?: readonly unknown[];
  getLineAndCharacterOfPosition(pos: number): { line: number; character: number };
}
export interface TsApi {
  version: string;
  ScriptTarget: { Latest: number };
  SyntaxKind: Record<string, number>;
  createSourceFile(name: string, text: string, target: number, setParents: boolean, kind?: number): TsSourceFile;
  forEachChild(node: TsNode, cb: (n: TsNode) => void): void;
  ScriptKind: Record<string, number>;
}

const DECL_KINDS: Record<string, string> = {
  FunctionDeclaration: "function",
  ClassDeclaration: "class",
  ClassExpression: "class",
  MethodDeclaration: "method",
  GetAccessor: "method",
  SetAccessor: "method",
  PropertyDeclaration: "property",
  PropertySignature: "property",
  MethodSignature: "method",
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
  ImportEqualsDeclaration: "import",
};

function scriptKindFor(ts: TsApi, file: string): number | undefined {
  if (file.endsWith(".tsx")) return ts.ScriptKind["TSX"];
  return ts.ScriptKind["TS"];
}

/** Facts for one file. `ts` is injected so the logic is testable without a TypeScript install. */
export function tsFileFacts(ts: TsApi, file: string, text: string): FileFacts {
  const kindsByNumber = new Map<number, string>();
  for (const [name, num] of Object.entries(ts.SyntaxKind)) if (!kindsByNumber.has(num)) kindsByNumber.set(num, name);
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindFor(ts, file));
  const lines = text.split("\n");
  const ambient = file.endsWith(".d.ts");
  const decls: Decl[] = [];
  const sites: Site[] = [];

  const position = (node: TsNode): { line: number; col_cp: number; nth: (token: string) => number } => {
    const start = node.getStart(sf);
    const lc = sf.getLineAndCharacterOfPosition(start);
    const lineText = lines[lc.line] ?? "";
    const col = cpCol(lineText, lc.character);
    return {
      line: lc.line + 1,
      col_cp: col,
      nth: (token) => {
        const i = tokenColumns(lineText, token).indexOf(col);
        if (i < 0) throw new Error(`${token} not found at ${file}:${String(lc.line + 1)}:${String(col)}`);
        return i;
      },
    };
  };

  const kindName = (n: TsNode): string => kindsByNumber.get(n.kind) ?? "";
  const isName = (n: TsNode | undefined): n is TsNode =>
    n !== undefined && ["Identifier", "PrivateIdentifier"].includes(kindName(n)) && (n.text ?? "") !== ""; // parser-made missing names have empty text

  const addDecl = (owner: TsNode, nameNode: TsNode, kind: string): void => {
    const token = nameNode.text ?? "";
    const p = position(nameNode);
    const flags = new Set<string>();
    const mods = (owner.modifiers ?? []).map(kindName);
    if (mods.includes("Decorator")) flags.add("decorated");
    if (mods.includes("ExportKeyword")) flags.add("exported");
    if (mods.includes("PrivateKeyword") || kindName(nameNode) === "PrivateIdentifier") flags.add("private");
    if (mods.includes("AbstractKeyword")) flags.add("abstract");
    if (
      ["FunctionDeclaration", "MethodDeclaration"].includes(kindName(owner)) &&
      owner.body === undefined &&
      !ambient &&
      !mods.includes("AbstractKeyword")
    ) {
      flags.add("overload");
    }
    if (kindName(owner) === "ClassDeclaration" || kindName(owner) === "InterfaceDeclaration") {
      flags.add(hasHeritage(owner) ? "has_bases" : "no_bases");
    }
    if (
      kindName(owner) === "Parameter" &&
      mods.some((m) => ["PublicKeyword", "PrivateKeyword", "ProtectedKeyword", "ReadonlyKeyword"].includes(m))
    ) {
      flags.add("parameter_property");
    }
    if (ambient) flags.add("ambient");
    if (
      [...token].some((c) => (c.codePointAt(0) ?? 0) > 0xffff) ||
      (lines[p.line - 1] ?? "").match(/[\u{10000}-\u{10FFFF}]/u)
    ) {
      flags.add("nonbmp_line");
    }
    decls.push({
      sym_id: `${file}:${String(p.line)}:${String(p.col_cp)}:${token}`,
      name: token,
      kind,
      file,
      line: p.line,
      col_cp: p.col_cp,
      flags: [...flags].sort(),
    });
  };

  const hasHeritage = (n: TsNode): boolean => {
    let found = false;
    ts.forEachChild(n, (c) => {
      if (kindName(c) === "HeritageClause") found = true;
    });
    return found;
  };

  const visit = (node: TsNode): void => {
    const name = kindName(node);
    const declKind = DECL_KINDS[name];
    if (declKind !== undefined) {
      if (
        name === "ImportClause" ||
        name === "NamespaceImport" ||
        name === "ImportSpecifier" ||
        name === "ImportEqualsDeclaration"
      ) {
        if (isName(node.name)) addDecl(node, node.name, declKind);
      } else if (isName(node.name)) {
        addDecl(node, node.name, name === "ClassExpression" ? "class" : declKind);
      }
    }
    if (isName(node)) {
      const parentKind = kindName(node.parent);
      const token = node.text ?? "";
      const p = position(node);
      let kind: Site["kind"] = "ident";
      if (parentKind === "PropertyAccessExpression" && node.parent.name === node) kind = "attr";
      else if (parentKind === "ImportSpecifier") kind = "import_spec";
      else if (parentKind === "ExportSpecifier") kind = "export_spec";
      sites.push({ file, line: p.line, col_cp: p.col_cp, nth: p.nth(token), token, kind });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  sites.sort((a, b) => a.line - b.line || a.col_cp - b.col_cp);
  return { decls, sites, parse_ok: (sf.parseDiagnostics ?? []).length === 0 };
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
  const out: { tsVersion: string; decls: Decl[]; sites: Site[]; unparsed: string[]; parse_errors: string[] } = {
    tsVersion: ts.version,
    decls: [],
    sites: [],
    unparsed: [],
    parse_errors: [],
  };
  for (const rel of files) {
    try {
      const text = fs.readFileSync(path.join(root, rel), "utf8");
      const facts = tsFileFacts(ts, rel, text);
      out.decls.push(...facts.decls);
      out.sites.push(...facts.sites);
      if (!facts.parse_ok) out.parse_errors.push(rel);
    } catch {
      out.unparsed.push(rel);
    }
  }
  console.log(JSON.stringify(out));
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href)
  main();
