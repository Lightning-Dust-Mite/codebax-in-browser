// usage: node ts_eval.mjs <fixtures dir> <out.json>   (needs `typescript` resolvable)
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(process.env.TS_FROM ?? import.meta.url);
const ts = require("typescript");
const fx = path.resolve(process.argv[2]);
const labels = JSON.parse(fs.readFileSync(path.join(fx, "labels.json"), "utf8"));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cpCol = (text, u16) => [...text.slice(0, u16)].length;
const u16Col = (text, cp) => [...text].slice(0, cp).join("").length;
function resolveLoc(loc) {
  const text = fs.readFileSync(path.join(fx, loc.file), "utf8").split("\n")[loc.line - 1];
  const re = new RegExp("(?<![\\w$])" + esc(loc.token) + "(?![\\w$])", "g");
  const hits = [...text.matchAll(re)].map((m) => cpCol(text, m.index));
  return `${loc.file}:${loc.line}:${hits[loc.nth]}`;
}
const roots = {};
const results = {};
for (const s of labels.symbols.filter((x) => x.lang === "ts")) {
  const proj = s.def.file.split("/").slice(0, 2).join("/");
  (roots[proj] ??= []).push(s);
}
for (const [proj, syms] of Object.entries(roots)) {
  const dir = path.join(fx, proj);
  const cfgPath = path.join(dir, "tsconfig.json");
  let files, opts;
  if (fs.existsSync(cfgPath)) {
    const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(cfgPath, ts.sys.readFile).config, ts.sys, dir);
    files = parsed.fileNames; opts = parsed.options;
  } else {
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".ts") ? [path.join(d, e.name)] : []);
    files = walk(dir);
    opts = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true };
  }
  const host = {
    getScriptFileNames: () => files, getScriptVersion: () => "1",
    getScriptSnapshot: (f) => fs.existsSync(f) ? ts.ScriptSnapshot.fromString(fs.readFileSync(f, "utf8")) : undefined,
    getCurrentDirectory: () => dir, getCompilationSettings: () => opts,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o), fileExists: ts.sys.fileExists, readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory, directoryExists: ts.sys.directoryExists, getDirectories: ts.sys.getDirectories,
  };
  const ls = ts.createLanguageService(host, ts.createDocumentRegistry());
  const toPos = (file, line, col) => { const t = fs.readFileSync(file, "utf8"); const lines = t.split("\n"); let off = 0; for (let i = 0; i < line; i++) off += lines[i].length + 1; return off + u16Col(lines[line], col); };
  const toStr = (file, start) => { const t = fs.readFileSync(file, "utf8"); const before = t.slice(0, start); const line = before.split("\n").length - 1; const lt = t.split("\n")[line]; const col = cpCol(lt, start - (before.lastIndexOf("\n") + 1)); return `${path.relative(fx, file)}:${line + 1}:${col}`; };
  for (const s of syms) {
    const d = resolveLoc(s.def);
    const occ = [d, ...s.refs.map(resolveLoc)];
    const res = { definitions: {}, references: null };
    for (const o of occ) {
      const [f, l, c] = o.split(/:(?=\d+:\d+$)/).flatMap((x, i) => (i ? x.split(":") : [x]));
      const file = path.join(fx, f);
      const defs = ls.getDefinitionAtPosition(file, toPos(file, +l - 1, +c));
      const cands = [...new Set((defs ?? []).map((x) => toStr(x.fileName, x.textSpan.start)))]; // dedupe identical locations, keep ALL candidates
      res.definitions[o] = !cands.length ? null : cands.length === 1 ? cands[0] : cands;
    }
    const [f, l, c] = d.split(/:(?=\d+:\d+$)/).flatMap((x, i) => (i ? x.split(":") : [x]));
    const file = path.join(fx, f);
    const refs = ls.findReferences(file, toPos(file, +l - 1, +c));
    res.references = refs ? refs.flatMap((r) => r.references.map((x) => toStr(x.fileName, x.textSpan.start))) : null;
    results[s.id] = res;
  }
}
fs.writeFileSync(process.argv[3], JSON.stringify(results, null, 1));
