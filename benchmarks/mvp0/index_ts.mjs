// Build an occurrence->definition index for a TS repo snapshot with the TS checker (no repo code executed).
// usage: node index_ts.mjs <repo dir> <out dir>   (TS_FROM=<path to package.json that resolves typescript>)
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib"; import { createRequire } from "node:module";
const ts = createRequire(process.env.TS_FROM ?? import.meta.url)("typescript");
const [repo, outDir] = process.argv.slice(2).map((p) => path.resolve(p));
fs.mkdirSync(outDir, { recursive: true });
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.name === "node_modules" || e.name.startsWith(".") ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith(".d.ts") ? [path.join(d, e.name)] : []);
const files = walk(repo);
const t0 = performance.now(), m0 = process.memoryUsage();
const program = ts.createProgram(files, { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.React, noEmit: true, skipLibCheck: true, types: [], allowJs: false, strict: false, resolveJsonModule: true });
const checker = program.getTypeChecker();
const tProgram = performance.now();
const fileIds = new Map(); const idOf = (f) => (fileIds.has(f) ? fileIds.get(f) : (fileIds.set(f, fileIds.size), fileIds.size - 1));
const shards = {}; let occ = 0, resolved = 0, external = 0, unresolved = 0;
for (const sf of program.getSourceFiles()) {
  if (!files.includes(sf.fileName)) continue;
  const rows = [];
  const visit = (n) => {
    if (ts.isIdentifier(n)) {
      occ++;
      let sym = checker.getSymbolAtLocation(n);
      if (sym && sym.flags & ts.SymbolFlags.Alias) { try { sym = checker.getAliasedSymbol(sym); } catch { /* keep */ } }
      const d = sym?.declarations?.[0];
      if (!d) unresolved++;
      else if (!files.includes(d.getSourceFile().fileName)) external++;
      else { resolved++; const nm = ts.getNameOfDeclaration(d) ?? d; rows.push(n.getStart(sf), n.getEnd(), idOf(d.getSourceFile().fileName), nm.getStart()); }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  shards[path.relative(repo, sf.fileName)] = rows;
}
const tIndex = performance.now();
const bin = {}; let totalBytes = 0;
for (const [f, rows] of Object.entries(shards)) { const a = Int32Array.from(rows); bin[f] = a; totalBytes += a.byteLength; }
fs.writeFileSync(path.join(outDir, "files.json"), JSON.stringify([...fileIds.keys()].map((f) => path.relative(repo, f))));
fs.writeFileSync(path.join(outDir, "shards.json"), JSON.stringify(Object.fromEntries(Object.entries(shards))));
const gz = zlib.gzipSync(Buffer.concat(Object.values(bin).map((a) => Buffer.from(a.buffer))), { level: 9 }).length;
const loc = files.reduce((n, f) => n + fs.readFileSync(f, "utf8").split("\n").length, 0);
const m1 = process.memoryUsage();
console.log(JSON.stringify({ files: files.length, loc, createProgram_ms: Math.round(tProgram - t0), indexWalk_ms: Math.round(tIndex - tProgram), identifiers: occ, resolved_in_repo: resolved, resolved_external_or_lib: external, unresolved, rawIndexBytes: totalBytes, gzBytes: gz, bytesPerLoc: +(totalBytes / loc).toFixed(1), rssMB: Math.round(m1.rss / 1e6), heapMB: Math.round(m1.heapUsed / 1e6) }, null, 1));
