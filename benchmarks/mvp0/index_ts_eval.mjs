// Validate the occurrence->definition index builder against labeled TS fixtures: emits results.json for scorer/score.py.
// usage: node index_ts_eval.mjs <fixtures dir> <out.json>
import fs from "node:fs"; import path from "node:path"; import { createRequire } from "node:module";
const ts = createRequire(process.env.TS_FROM ?? import.meta.url)("typescript");
const fx = path.resolve(process.argv[2]);
const labels = JSON.parse(fs.readFileSync(path.join(fx, "labels.json"), "utf8"));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cp = (t, u) => [...t.slice(0, u)].length;
const resolveLoc = (l) => { const t = fs.readFileSync(path.join(fx, l.file), "utf8").split("\n")[l.line - 1]; const h = [...t.matchAll(new RegExp("(?<![\\w$])" + esc(l.token) + "(?![\\w$])", "g"))].map((m) => cp(t, m.index)); return `${l.file}:${l.line}:${h[l.nth]}`; };
const posStr = (sf, off) => { const { line, character } = sf.getLineAndCharacterOfPosition(off); const lt = sf.text.split("\n")[line]; return `${path.relative(fx, sf.fileName)}:${line + 1}:${cp(lt, character)}`; };
const projects = {};
for (const s of labels.symbols.filter((x) => x.lang === "ts")) (projects[s.def.file.split("/").slice(0, 2).join("/")] ??= []).push(s);
const results = {};
for (const [proj, syms] of Object.entries(projects)) {
  const dir = path.join(fx, proj); const cfg = path.join(dir, "tsconfig.json");
  let names, opts;
  if (fs.existsSync(cfg)) { const p = ts.parseJsonConfigFileContent(ts.readConfigFile(cfg, ts.sys.readFile).config, ts.sys, dir); names = p.fileNames; opts = p.options; }
  else { const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".ts") ? [path.join(d, e.name)] : []); names = walk(dir); opts = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true }; }
  const program = ts.createProgram(names, opts); const checker = program.getTypeChecker();
  const defOf = new Map(); const usesOf = new Map(); // occurrence -> def ; def -> [occurrences]
  for (const sf of program.getSourceFiles()) {
    if (!names.includes(sf.fileName)) continue;
    const visit = (n) => {
      if (ts.isIdentifier(n)) {
        let sym = checker.getSymbolAtLocation(n);
        if (sym && sym.flags & ts.SymbolFlags.Alias) { try { sym = checker.getAliasedSymbol(sym); } catch {} }
        const d = sym?.declarations?.[0];
        if (d && names.includes(d.getSourceFile().fileName)) { const nm = ts.getNameOfDeclaration(d) ?? d; const o = posStr(sf, n.getStart(sf)), df = posStr(d.getSourceFile(), nm.getStart()); defOf.set(o, df); (usesOf.get(df) ?? usesOf.set(df, []).get(df)).push(o); }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  for (const s of syms) {
    const d = resolveLoc(s.def); const occ = [d, ...s.refs.map(resolveLoc)];
    const r = { definitions: {}, references: null };
    for (const o of occ) r.definitions[o] = defOf.get(o) ?? null;
    const key = defOf.get(d) ?? d; r.references = (usesOf.get(key) ?? []).filter((x) => x !== key);
    results[s.id] = r;
  }
}
fs.writeFileSync(process.argv[3], JSON.stringify(results, null, 1)); console.log("ok", Object.keys(results).length);
