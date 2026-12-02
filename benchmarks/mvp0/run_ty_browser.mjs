// usage: node run_ty_browser.mjs <queries.json> <ty_wasm pkg dir> <out results.json>
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const [qfile, pkg, out] = process.argv.slice(2);
const here = path.dirname(new URL(import.meta.url).pathname);
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".html": "text/html" };
const routes = { "/pkg/": pkg, "/bench/": here };
const srv = http.createServer((req, res) => {
  for (const [pre, dir] of Object.entries(routes)) if (req.url.startsWith(pre)) {
    const f = path.join(dir, req.url.slice(pre.length).split("?")[0]);
    if (f.startsWith(dir) && fs.existsSync(f)) { res.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }); return fs.createReadStream(f).pipe(res); }
  }
  if (req.url === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html><body>bench</body></html>"); }
  res.writeHead(404); res.end();
}).listen(0);
const port = srv.address().port;
const browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
const page = await browser.newPage();
const projects = JSON.parse(fs.readFileSync(qfile, "utf8"));
const base = `http://localhost:${port}`;
await page.goto(base + "/");
const cdp = await page.context().newCDPSession(page);
const res = await page.evaluate(async ({ projects, base }) => {
  const w = new Worker(base + "/bench/ty_worker.mjs", { type: "module" });
  return await new Promise((ok, err) => { w.onmessage = (e) => ok(e.data); w.onerror = (e) => err(String(e.message)); w.postMessage({ jsUrl: base + "/pkg/ty_wasm.js", wasmUrl: base + "/pkg/ty_wasm_bg.wasm", projects }); });
}, { projects, base });
const metrics = Object.fromEntries((await cdp.send("Performance.getMetrics").catch(() => ({ metrics: [] }))).metrics.map((m) => [m.name, m.value]));
fs.writeFileSync(out, JSON.stringify(res.results, null, 1));
fs.writeFileSync(out.replace(/\.json$/, ".timings.json"), JSON.stringify({ ...res.timings, workerHeap: res.heap, chromium: browser.version(), pageJSHeapUsed: metrics.JSHeapUsedSize }, null, 1));
console.log(JSON.stringify(res.timings, null, 1));
await browser.close(); srv.close();
