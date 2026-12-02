// Persisted-index lookup latency in Chromium: store per-file Int32 shards in IndexedDB, then (after a fresh page load) time click->definition lookups.
// usage: node run_index_lookup.mjs <index dir (files.json, shards.json)> <out.json>
import { chromium } from "playwright"; import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const [dir, outFile] = process.argv.slice(2).map((p) => path.resolve(p));
const srv = http.createServer((req, res) => { if (req.url === "/") { res.setHeader("content-type", "text/html"); return res.end("<html><body>idx</body></html>"); } const f = path.join(dir, req.url.slice(1)); if (fs.existsSync(f)) return fs.createReadStream(f).pipe(res); res.writeHead(404); res.end(); }).listen(0);
const base = `http://localhost:${srv.address().port}`;
const browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
const ctx = await browser.newContext(); const page = await ctx.newPage();
await page.goto(base + "/");
const store = await page.evaluate(async (base) => {
  const shards = await (await fetch(base + "/shards.json")).json();
  indexedDB.deleteDatabase("cbx-idx");
  const db = await new Promise((ok, err) => { const r = indexedDB.open("cbx-idx", 1); r.onupgradeneeded = () => r.result.createObjectStore("s"); r.onsuccess = () => ok(r.result); r.onerror = err; });
  const t = performance.now();
  await new Promise((ok, err) => { const tx = db.transaction("s", "readwrite"); const st = tx.objectStore("s"); for (const [f, rows] of Object.entries(shards)) st.put(Int32Array.from(rows), f); tx.oncomplete = ok; tx.onerror = err; });
  db.close();
  return { files: Object.keys(shards).length, storeMs: performance.now() - t, keys: Object.keys(shards).filter((f) => shards[f].length), sizes: Object.fromEntries(Object.entries(shards).map(([f, r]) => [f, r.length / 4])) };
}, base);
// fresh page = cold JS, warm disk: this is the "click after page load" path
const page2 = await ctx.newPage(); await page2.goto(base + "/");
const res = await page2.evaluate(async ({ keys, sizes }) => {
  const t0 = performance.now();
  const db = await new Promise((ok, err) => { const r = indexedDB.open("cbx-idx", 1); r.onsuccess = () => ok(r.result); r.onerror = err; });
  const openMs = performance.now() - t0;
  const get = (k) => new Promise((ok, err) => { const r = db.transaction("s").objectStore("s").get(k); r.onsuccess = () => ok(r.result); r.onerror = err; });
  const find = (a, pos) => { let lo = 0, hi = a.length / 4 - 1; while (lo <= hi) { const m = (lo + hi) >> 1; const s = a[m * 4], e = a[m * 4 + 1]; if (pos < s) hi = m - 1; else if (pos >= e) lo = m + 1; else return [a[m * 4 + 2], a[m * 4 + 3]]; } return null; };
  const lat = [], first = [];
  for (let i = 0; i < 400; i++) {
    const k = keys[(i * 7919) % keys.length]; const q0 = performance.now();
    const a = await get(k); const r = find(a, a[(((i * 31) % (a.length / 4)) * 4)] ); // look up an occurrence start
    const ms = performance.now() - q0; (i === 0 ? first : lat).push(ms);
    if (!r) throw new Error("lookup miss");
  }
  lat.sort((x, y) => x - y);
  return { openMs, firstLookupMs: first[0], n: lat.length, p50: lat[Math.floor(lat.length / 2)], p95: lat[Math.floor(lat.length * 0.95)], max: lat.at(-1), heapUsed: performance.memory?.usedJSHeapSize };
}, { keys: store.keys, sizes: store.sizes });
const out = { shardsFiles: store.files, storeMs: store.storeMs, ...res, chromium: browser.version() };
fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); console.log(JSON.stringify(out, null, 1));
await browser.close(); srv.close();
