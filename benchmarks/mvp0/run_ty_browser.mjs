// usage: node run_ty_browser.mjs <queries.json> <ty_wasm pkg dir> <out results.json>
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { staticServer } from "./serve.mjs";
const [qfile, pkg, out] = process.argv.slice(2);
const here = path.dirname(new URL(import.meta.url).pathname);
const srv = await staticServer({ "/pkg/": pkg, "/bench/": here }, { index: "<html><body>bench</body></html>" });
const port = srv.address().port;
const browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
const page = await browser.newPage();
const projects = JSON.parse(fs.readFileSync(qfile, "utf8"));
const base = `http://127.0.0.1:${port}`;
await page.goto(base + "/");
const cdp = await page.context().newCDPSession(page);
const res = await page.evaluate(async ({ projects, base }) => {
  const w = new Worker(base + "/bench/ty_worker.mjs", { type: "module" });
  return await new Promise((ok, err) => { w.onmessage = (e) => (e.data.error ? err(e.data.error) : ok(e.data)); w.onerror = (e) => err(String(e.message)); w.postMessage({ jsUrl: base + "/pkg/ty_wasm.js", wasmUrl: base + "/pkg/ty_wasm_bg.wasm", projects }); });
}, { projects, base });
const metrics = Object.fromEntries((await cdp.send("Performance.getMetrics").catch(() => ({ metrics: [] }))).metrics.map((m) => [m.name, m.value]));
fs.writeFileSync(out, JSON.stringify(res.results, null, 1));
fs.writeFileSync(out.replace(/\.json$/, ".timings.json"), JSON.stringify({ ...res.timings, workerHeap: res.heap, chromium: browser.version(), pageJSHeapUsed: metrics.JSHeapUsedSize }, null, 1));
console.log(JSON.stringify(res.timings, null, 1));
await browser.close(); srv.close();
