// Browser memory attribution probe: sum RSS (KB) of all processes in the Chromium process tree at phases:
// baseline -> after analyzer worker init -> after queries -> after worker.terminate() + settle.
// usage: node mem_probe.mjs <pyright|ty|none> <q-py.json> <out.json>   (env: PYRIGHT_DIST, TY_PKG)
import { chromium } from "playwright"; import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import { execSync } from "node:child_process";
const [engine, qfile, outFile] = process.argv.slice(2);
const dist = process.env.PYRIGHT_DIST, pkg = process.env.TY_PKG, here = path.dirname(new URL(import.meta.url).pathname);
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".html": "text/html" };
const routes = { "/pyright/": dist, "/ty/": pkg, "/bench/": here };
const srv = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]);
  for (const [pre, dir] of Object.entries(routes)) if (dir && u.startsWith(pre)) { const f = path.join(dir, u.slice(pre.length)); if (f.startsWith(dir) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { "content-type": types[path.extname(f)] ?? "text/plain" }); return fs.createReadStream(f).pipe(res); } }
  if (u === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html><body>mem</body></html>"); } res.writeHead(404); res.end(); }).listen(0);
const base = `http://localhost:${srv.address().port}`;
const marker = "cbxmem" + Date.now(); const browser = await chromium.launch({ args: [`--cbx-marker=${marker}`] });
const bpid = Number(execSync(`ps -axo pid=,command= | grep -- "--cbx-marker=${marker}" | grep -v -- "--type=" | grep -v grep | head -1`).toString().trim().split(/\s+/)[0]);
const rssTree = () => { const rows = execSync("ps -axo pid=,ppid=,rss=").toString().trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number)); const kids = new Map(); for (const [p, pp, r] of rows) (kids.get(pp) ?? kids.set(pp, []).get(pp)).push([p, r]); let sum = 0; const st = [bpid]; const own = rows.find((r) => r[0] === bpid); if (own) sum += own[2]; while (st.length) { for (const [p, r] of kids.get(st.pop()) ?? []) { sum += r; st.push(p); } } return Math.round(sum / 1024); };
const page = await browser.newPage(); await page.goto(base + "/"); await new Promise((r) => setTimeout(r, 1500));
const series = { engine, baseline_MB: rssTree() };
const projects = JSON.parse(fs.readFileSync(qfile, "utf8")); const p = projects["py/pkg_imports"];
if (engine === "pyright") {
  await page.evaluate(async ({ base, p }) => {
    window.w = new Worker(base + "/pyright/worker.js"); let id = 0; const pending = new Map(); let ready; const rp = new Promise((o) => (ready = o));
    w.onmessage = (e) => { const m = e.data; if (m.method === "pyright/ready") ready(); else if (m.method && m.id !== undefined) w.postMessage({ jsonrpc: "2.0", id: m.id, result: m.method === "workspace/configuration" ? m.params.items.map(() => ({})) : null }); else if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } };
    window.req = (method, params) => new Promise((ok) => { const i = ++id; pending.set(i, ok); w.postMessage({ jsonrpc: "2.0", id: i, method, params }); });
    await rp; const root = "file:///py/pkg_imports"; await req("initialize", { processId: null, rootUri: root, capabilities: { workspace: { configuration: true } } }); w.postMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
    for (const [f, text] of Object.entries(p.files)) if (f.endsWith(".py")) w.postMessage({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: "file:///" + f, languageId: "python", version: 1, text } } });
  }, { base, p });
  await new Promise((r) => setTimeout(r, 2000)); series.afterInit_MB = rssTree();
  await page.evaluate(async () => { for (let i = 0; i < 50; i++) await req("textDocument/definition", { textDocument: { uri: "file:///py/pkg_imports/app/other.py" }, position: { line: 5, character: 18 } }); });
  await new Promise((r) => setTimeout(r, 1000)); series.afterQueries_MB = rssTree();
  await page.evaluate(() => w.terminate());
} else if (engine === "ty") {
  await page.evaluate(async ({ base, p }) => {
    const mod = await import(base + "/ty/ty_wasm.js"); const bytes = await (await fetch(base + "/ty/ty_wasm_bg.wasm")).arrayBuffer(); await mod.default({ module_or_path: await WebAssembly.compile(bytes) });
    window.ws = new mod.Workspace("/py/pkg_imports", mod.PositionEncoding.Utf32, {}); window.h = {}; for (const [f, t] of Object.entries(p.files)) if (f.endsWith(".py")) h[f] = ws.openFile("/" + f, t); window.mod = mod;
  }, { base, p });
  await new Promise((r) => setTimeout(r, 1000)); series.afterInit_MB = rssTree();
  await page.evaluate(() => { for (let i = 0; i < 50; i++) ws.gotoDefinition(h["py/pkg_imports/app/other.py"], new mod.Position(6, 19)); });
  await new Promise((r) => setTimeout(r, 1000)); series.afterQueries_MB = rssTree();
  await page.evaluate(() => { ws.free(); }); // wasm instance lives in page (no worker here): note, not terminable without a worker
}
await new Promise((r) => setTimeout(r, 6000)); series.afterTerminate6s_MB = rssTree();
await new Promise((r) => setTimeout(r, 24000)); series.afterTerminate30s_MB = rssTree();
fs.writeFileSync(outFile, JSON.stringify(series, null, 1)); console.log(JSON.stringify(series));
await browser.close(); srv.close();
