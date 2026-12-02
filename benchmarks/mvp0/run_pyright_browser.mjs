// usage: node run_pyright_browser.mjs <queries.json> <pyright dist/playground dir> <out results.json>
// Talks raw LSP JSON-RPC to pyright's official browser worker over postMessage (no bundler).
import { chromium } from "playwright";
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const [qfile, dist, out] = process.argv.slice(2);
const types = { ".js": "text/javascript", ".json": "application/json", ".html": "text/html" };
const srv = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split("?")[0]);
  const f = path.join(dist, u === "/" ? "index.html" : u);
  if (f.startsWith(dist) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { "content-type": types[path.extname(f)] ?? "text/plain" }); return fs.createReadStream(f).pipe(res); }
  res.writeHead(404); res.end();
}).listen(0);
const base = `http://localhost:${srv.address().port}`;
const browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
const page = await browser.newPage();
await page.goto(base + "/");
const projects = JSON.parse(fs.readFileSync(qfile, "utf8"));
const res = await page.evaluate(async ({ projects, base }) => {
  const u16 = (t, cp) => [...t].slice(0, cp).join("").length;
  const fromU16 = (t, c) => { let n = 0, i = 0; for (const ch of t) { if (n >= c) return i; n += ch.length; i++; } return i; };
  const results = {}, lat = [], timings = {};
  for (const [proj, p] of Object.entries(projects)) {
    const t0 = performance.now();
    const w = new Worker(base + "/worker.js");
    let id = 0; const pending = new Map(); let ready;
    const readyP = new Promise((ok) => (ready = ok));
    w.onmessage = (e) => {
      const m = e.data;
      if (m.method === "pyright/ready") ready();
      else if (m.method && m.id !== undefined) w.postMessage({ jsonrpc: "2.0", id: m.id, result: m.method === "workspace/configuration" ? m.params.items.map(() => ({})) : null });
      else if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
    };
    const req = (method, params) => new Promise((ok) => { const i = ++id; pending.set(i, ok); w.postMessage({ jsonrpc: "2.0", id: i, method, params }); });
    const note = (method, params) => w.postMessage({ jsonrpc: "2.0", method, params });
    await readyP; const tReady = performance.now();
    const root = "file:///" + proj;
    await req("initialize", { processId: null, rootUri: root, workspaceFolders: [{ uri: root, name: "w" }], capabilities: { workspace: { configuration: true }, textDocument: { definition: {}, references: {} } } });
    note("initialized", {});
    const uriOf = (f) => "file:///" + f;
    for (const [f, text] of Object.entries(p.files)) if (f.endsWith(".py")) note("textDocument/didOpen", { textDocument: { uri: uriOf(f), languageId: "python", version: 1, text } });
    timings[proj] = { worker_ready_ms: tReady - t0 };
    const toStr = (loc) => { const f = decodeURIComponent(loc.uri.replace("file:///", "")); const t = (p.files[f] ?? "").split("\n")[loc.range.start.line] ?? ""; return `${f}:${loc.range.start.line + 1}:${fromU16(t, loc.range.start.character)}`; };
    const pos = (o) => { const [f, l, c] = o.split(/:(?=\d+:\d+$)/).flatMap((x, i) => (i ? x.split(":") : [x])); const t = p.files[f].split("\n")[+l - 1]; return { f, params: { textDocument: { uri: uriOf(f) }, position: { line: +l - 1, character: u16(t, +c) } } }; };
    for (const s of p.symbols) {
      const r = { definitions: {}, references: null };
      for (const o of s.occ) {
        const { params } = pos(o); const q0 = performance.now();
        let x = await req("textDocument/definition", params); lat.push({ kind: "def", ms: performance.now() - q0 });
        x = Array.isArray(x) ? x : x ? [x] : [];
        x = x.map((y) => ({ uri: y.targetUri ?? y.uri, range: y.targetSelectionRange ?? y.range }));
        r.definitions[o] = !x.length ? null : x.length > 1 ? "ambiguous" : toStr(x[0]);
      }
      const { params } = pos(s.def); const q0 = performance.now();
      const refs = await req("textDocument/references", { ...params, context: { includeDeclaration: false } }); lat.push({ kind: "ref", ms: performance.now() - q0 });
      r.references = refs ? refs.map(toStr) : null; results[s.id] = r;
    }
    w.terminate();
  }
  const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  const d = lat.filter((x) => x.kind === "def").map((x) => x.ms), rf = lat.filter((x) => x.kind === "ref").map((x) => x.ms);
  return { results, timings: { perProject: timings, def: { n: d.length, p50: pct(d, 0.5), p95: pct(d, 0.95), max: Math.max(...d) }, ref: { n: rf.length, p50: pct(rf, 0.5), p95: pct(rf, 0.95), max: Math.max(...rf) } } };
}, { projects, base });
fs.writeFileSync(out, JSON.stringify(res.results, null, 1));
fs.writeFileSync(out.replace(/\.json$/, ".timings.json"), JSON.stringify({ ...res.timings, chromium: browser.version() }, null, 1));
console.log(JSON.stringify(res.timings, null, 1));
await browser.close(); srv.close();
