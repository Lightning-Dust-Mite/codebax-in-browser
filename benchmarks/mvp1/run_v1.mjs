// V1 (CIB-19): modifier-click -> painted result on a REAL github.com blob page, service worker idle-terminated, CPU 4x throttle.
// usage: node run_v1.mjs <ext dir> <variant A|B|C> <clicks> <idle_s> <out.json> [headed]
// No Playwright and no debugger on the extension: raw CDP over the PAGE websocket only (a SW attachment keeps the SW alive).
import http from "node:http"; import { spawn, execSync } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { chromium } from "playwright";
const [ext, variant, clicksArg, idleArg, outFile, headedArg] = process.argv.slice(2); const clicks = +clicksArg, idle = +idleArg, headed = headedArg === "headed";
const PORT = 47835, CDP = 9333, REPO = "pallets-eco/blinker", SHA = "c3364059663df1ddce32799d6b1922af89a345f6", FILE = "src/blinker/base.py";
const TOKEN = { line: 494, word: "NamedSignal", wantLine: 464 }; // usage inside Namespace.signal -> class NamedSignal
const shardKey = `shard:${REPO}@${SHA}:${FILE}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Shard: definitions found by regex in the pinned file, padded with distinct dummy names to ~1500 entries (realistic KB-scale).
const src = execSync(`gh api -H "Accept: application/vnd.github.raw" "repos/${REPO}/contents/${FILE}?ref=${SHA}"`, { maxBuffer: 5e6 }).toString();
const shardObj = {}; src.split("\n").forEach((l, i) => { const m = l.match(/^\s*(?:async\s+)?(?:def|class)\s+(\w+)/); if (m) shardObj[m[1]] = i + 1; });
if (shardObj[TOKEN.word] !== TOKEN.wantLine) { console.error("fixture drift: def line", shardObj[TOKEN.word]); process.exit(3); }
for (let i = 0; Object.keys(shardObj).length < 1500; i++) shardObj[`pad_symbol_${i}`] = (i % 900) + 1;
const shardJson = JSON.stringify(shardObj);
const events = [];
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname === "/config") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ variant, shardKey })); }
  if (u.pathname === "/shard.json") return res.end(shardJson);
  events.push({ name: u.searchParams.get("name"), t: Date.now(), ...Object.fromEntries(u.searchParams) }); res.end("ok");
}).listen(PORT, "127.0.0.1");
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v1-"));
const p = spawn(chromium.executablePath(), [...(headed ? [] : ["--headless=new"]), `--remote-debugging-port=${CDP}`, `--user-data-dir=${prof}`, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-first-run", "--disable-features=DisableLoadExtensionCommandLineSwitch", "about:blank"], { stdio: "ignore" });
async function until(f, ms, what) { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(300); } }
const out = { harness: "run_v1.mjs", variant, clicks, idle_s: idle, throttle: 4, headed, url: `https://github.com/${REPO}/blob/${SHA}/${FILE}`, runs: [], notes: [] };
function finish(code) { fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); p.kill(); srv.close(); try { fs.rmSync(prof, { recursive: true, force: true }); } catch {} process.exit(code); }
try {
  await until(() => events.some((e) => e.name === "installed"), 60000, "extension install");
  const tab = await (await fetch(`http://127.0.0.1:${CDP}/json/new?${out.url}`, { method: "PUT" })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const cdp = (method, params = {}) => new Promise((ok) => { pend.set(++id, ok); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expression) => (await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
  await cdp("Emulation.setCPUThrottlingRate", { rate: 4 });
  await until(async () => (await ev("document.documentElement.dataset.cbxState")) === `ready-${variant}`, 90000, "content script ready");
  out.notes.push("content script ready; page title: " + (await ev("document.title")));
  if ((await ev("document.title")).startsWith("Unicorn")) throw new Error("github-unavailable: GitHub served its error page (HTTP 5xx) to the automated browser; run is BLOCKED, not a measurement");
  for (let i = 1; i <= clicks; i++) {
    await sleep(idle * 1000); // idle so the service worker terminates (no debugger on it)
    await ev(`delete document.documentElement.dataset.cbxResult`);
    // GitHub lays the file out lazily, so one scrollIntoView lands off target; repeat until the row top is stable and inside the viewport.
    const settled = await ev(`(async () => { let last = null; const seen = []; for (let k = 0; k < 20; k++) { const row = document.getElementById("LC${TOKEN.line}"); if (!row) return { ok: false, seen, why: 'no-row' }; row.scrollIntoView({ block: "center" }); await new Promise((r) => setTimeout(r, 500)); const t = Math.round(document.getElementById("LC${TOKEN.line}").getBoundingClientRect().top); seen.push(t); if (t === last && t > 20 && t < innerHeight - 40) return { ok: true, seen, innerHeight }; last = t; } return { ok: false, seen, innerHeight }; })()`);
    if (!settled?.ok) { out.runs.push({ i, error: "token row never settled in viewport", settled }); continue; }
    const pos = await ev(`(() => { const row = document.getElementById("LC${TOKEN.line}") ?? document.querySelector('[data-line-number="${TOKEN.line}"]'); if (!row) return null; const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const k = n.textContent.indexOf("${TOKEN.word}"); if (k >= 0) { const r = document.createRange(); r.setStart(n, k + 2); r.setEnd(n, k + 3); const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } } return null; })()`);
    if (!pos) { out.runs.push({ i, error: "token not found" }); continue; }
    const mod = process.platform === "darwin" ? 4 : 2;
    for (const [type, extra] of [["mouseMoved", {}], ["mousePressed", { button: "left", clickCount: 1 }], ["mouseReleased", { button: "left", clickCount: 1 }]]) await cdp("Input.dispatchMouseEvent", { type, x: pos.x, y: pos.y, modifiers: mod, ...extra });
    const r = await until(() => ev(`document.documentElement.dataset.cbxResult`), 15000, "result").catch(() => null);
    out.runs.push({ i, ...(r ? JSON.parse(r) : { error: "no result" }) });
    await ev(`document.querySelectorAll('[style*="outline"]').forEach(e => e.style.outline = "")`);
  }
  finish(out.runs.some((r) => typeof r.ms === "number") ? 0 : 1); // exit 0 only if at least one click produced a timing
} catch (e) { out.notes.push("ERROR " + e.message); finish(1); }
