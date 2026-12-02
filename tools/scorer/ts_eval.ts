// usage: node ts_eval.ts <fixtures dir> <out.json>   (needs `typescript` resolvable; TS_FROM = path to resolve it from)
// Adapter that answers go-to-definition / find-references with the TypeScript language service, for the scorer.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { candidates, cpCol, tokenColumns, u16Col } from "./pos.ts";

// The subset of the `typescript` API used here. Loaded dynamically so the repository does not depend on a TypeScript version.
interface TsSpan {
  start: number;
}
interface TsLocation {
  fileName: string;
  textSpan: TsSpan;
}
interface TsLanguageService {
  getDefinitionAtPosition(file: string, pos: number): readonly TsLocation[] | undefined;
  findReferences(file: string, pos: number): readonly { references: readonly TsLocation[] }[] | undefined;
}
interface TsParsedConfig {
  fileNames: string[];
  options: object;
}
interface TsApi {
  sys: {
    readFile(f: string): string | undefined;
    fileExists(f: string): boolean;
    readDirectory(...args: never[]): string[];
    directoryExists(d: string): boolean;
    getDirectories(d: string): string[];
  };
  ScriptTarget: { ES2022: number };
  ModuleKind: { ESNext: number };
  ModuleResolutionKind: { Bundler: number };
  ScriptSnapshot: { fromString(text: string): unknown };
  readConfigFile(f: string, read: (f: string) => string | undefined): { config: unknown };
  parseJsonConfigFileContent(config: unknown, host: object, dir: string): TsParsedConfig;
  createLanguageService(host: object, registry: unknown): TsLanguageService;
  createDocumentRegistry(): unknown;
  getDefaultLibFilePath(options: object): string;
}

interface Loc {
  file: string;
  line: number;
  token: string;
  nth: number;
}
interface Label {
  id: string;
  lang: string;
  def: Loc;
  refs: Loc[];
}
interface Result {
  definitions: Record<string, string | string[] | null>;
  references: string[] | null;
}

const [fixturesArg, outFile] = process.argv.slice(2);
if (fixturesArg === undefined || outFile === undefined) {
  console.error("usage: node ts_eval.ts <fixtures dir> <out.json>");
  process.exit(2);
}
const require = createRequire(process.env["TS_FROM"] ?? import.meta.url);
const ts = require("typescript") as TsApi;
const fx = path.resolve(fixturesArg);
const labels = JSON.parse(fs.readFileSync(path.join(fx, "labels.json"), "utf8")) as { symbols: Label[] };

function resolveLoc(loc: Loc): string {
  const text = fs.readFileSync(path.join(fx, loc.file), "utf8").split("\n")[loc.line - 1] ?? "";
  const col = tokenColumns(text, loc.token)[loc.nth];
  if (col === undefined)
    throw new Error(`token ${loc.token}#${String(loc.nth)} not found at ${loc.file}:${String(loc.line)}`);
  return `${loc.file}:${loc.line}:${col}`;
}

/** Split `file:line:col` where the file part may itself contain colons. */
function parseOccurrence(occ: string): { file: string; line: number; col: number } {
  const m = /^(.*):(\d+):(\d+)$/.exec(occ);
  if (m?.[1] === undefined || m[2] === undefined || m[3] === undefined) throw new Error(`bad occurrence ${occ}`);
  return { file: m[1], line: Number(m[2]), col: Number(m[3]) };
}

function walk(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : [],
    );
}

const projects: Record<string, Label[]> = {};
const results: Record<string, Result> = {};
for (const s of labels.symbols.filter((x) => x.lang === "ts")) {
  const proj = s.def.file.split("/").slice(0, 2).join("/");
  const group = projects[proj] ?? [];
  group.push(s);
  projects[proj] = group;
}

for (const [proj, syms] of Object.entries(projects)) {
  const dir = path.join(fx, proj);
  const cfgPath = path.join(dir, "tsconfig.json");
  let files: string[];
  let opts: object;
  if (fs.existsSync(cfgPath)) {
    const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(cfgPath, ts.sys.readFile).config, ts.sys, dir);
    files = parsed.fileNames;
    opts = parsed.options;
  } else {
    files = walk(dir);
    opts = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
    };
  }
  const host = {
    getScriptFileNames: () => files,
    getScriptVersion: () => "1",
    getScriptSnapshot: (f: string) =>
      fs.existsSync(f) ? ts.ScriptSnapshot.fromString(fs.readFileSync(f, "utf8")) : undefined,
    getCurrentDirectory: () => dir,
    getCompilationSettings: () => opts,
    getDefaultLibFileName: (o: object) => ts.getDefaultLibFilePath(o),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };
  const ls = ts.createLanguageService(host, ts.createDocumentRegistry());
  const toPos = (file: string, line: number, col: number): number => {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    let off = 0;
    for (let i = 0; i < line; i++) off += (lines[i] ?? "").length + 1;
    return off + u16Col(lines[line] ?? "", col);
  };
  const toStr = (file: string, start: number): string => {
    const t = fs.readFileSync(file, "utf8");
    const before = t.slice(0, start);
    const line = before.split("\n").length - 1;
    const lineText = t.split("\n")[line] ?? "";
    const col = cpCol(lineText, start - (before.lastIndexOf("\n") + 1));
    return `${path.relative(fx, file)}:${line + 1}:${col}`;
  };
  for (const s of syms) {
    const d = resolveLoc(s.def);
    const occurrences = [d, ...s.refs.map(resolveLoc)];
    const res: Result = { definitions: {}, references: null };
    for (const o of occurrences) {
      const p = parseOccurrence(o);
      const file = path.join(fx, p.file);
      const defs = ls.getDefinitionAtPosition(file, toPos(file, p.line - 1, p.col));
      // Dedupe identical locations but keep ALL distinct candidates.
      res.definitions[o] = candidates((defs ?? []).map((x) => toStr(x.fileName, x.textSpan.start)));
    }
    const dp = parseOccurrence(d);
    const dFile = path.join(fx, dp.file);
    const refs = ls.findReferences(dFile, toPos(dFile, dp.line - 1, dp.col));
    res.references = refs ? refs.flatMap((r) => r.references.map((x) => toStr(x.fileName, x.textSpan.start))) : null;
    results[s.id] = res;
  }
}
fs.writeFileSync(outFile, JSON.stringify(results, null, 1));
