// V2 (CIB-20) harness v2. Samples macOS `footprint` per process of the browser tree.
// usage: node run_v2.mjs <ext dir with pyright/ copied in> <mode: control|normal|close_during|cancel> <cycles> <out.json> [headed]
// Differences from run 1: (a) the collector replies to the service worker only AFTER the sample tied to the event is taken;
// (b) the baseline is taken after the browser tree has settled; (c) the peak is sampled mid-analysis with the analyzer live;
// (d) samples keep per-process rows and start/end timestamps; (e) a no-offscreen `control` mode measures the noise floor.
import http from "node:http"; import { spawn, execSync } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { chromium } from "playwright";
const [ext, mode, cyclesArg, outFile, headedArg] = process.argv.slice(2); const cycles = +cyclesArg; const headed = headedArg === "headed"; const PORT = 47834;
if (!["control", "normal", "close_during", "cancel"].includes(mode) || !(cycles > 0) || !ext || !outFile) { console.error("bad args"); process.exit(2); }
const exe = chromium.executablePath(); const prof = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v2-"));
const args = [...(headed ? [] : ["--headless=new"]), `--user-data-dir=${prof}`, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-first-run", "--disable-features=DisableLoadExtensionCommandLineSwitch", "about:blank"];
const p = spawn(exe, args, { stdio: "ignore" });
const UNIT = { KB: 1 / 1024, MB: 1, GB: 1024 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function tree() {
  const rows = execSync("ps -axo pid=,ppid=,command=").toString().split("\n").map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], cmd: m[3] }));
  const kids = new Map(); for (const r of rows) (kids.get(r.ppid) ?? kids.set(r.ppid, []).get(r.ppid)).push(r);
  const out = [{ pid: p.pid, cmd: "" }]; const st = [p.pid];
  while (st.length) for (const r of kids.get(st.pop()) ?? []) { out.push(r); st.push(r.pid); }
  return out.map((r) => ({ pid: r.pid, kind: r.pid === p.pid ? "browser" : (r.cmd.match(/--type=([\w-]+)/)?.[1] ?? "other") + (r.cmd.includes("--extension-process") ? "+ext" : "") }));
}
function sampleOnce() {
  const t_start = Date.now(); const procs = [];
  for (const r of tree()) {
    try {
      const o = execSync(`footprint -p ${r.pid}`, { timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).toString();
      const m = o.match(/Footprint:\s+([\d.]+)\s+(KB|MB|GB)/); if (m) procs.push({ pid: r.pid, kind: r.kind, MB: Math.round(parseFloat(m[1]) * UNIT[m[2]] * 10) / 10 });
    } catch { /* process exited between ps and footprint */ }
  }
  return { t_start, t_end: Date.now(), MB: Math.round(procs.reduce((a, b) => a + b.MB, 0) * 10) / 10, procs };
}
const readyPolls = []; let settled = false; const t0 = Date.now(); const samples = []; const events = [];
const mark = (name, i) => { const s = sampleOnce(); samples.push({ name, i, t_ms: s.t_start - t0, dur_ms: s.t_end - s.t_start, MB: s.MB, n: s.procs.length, procs: s.procs }); return s; };
async function settle() { // stable when 3 consecutive samples ~10 s apart agree within 1%, min 30 s, cap 150 s
  const hist = []; const start = Date.now();
  for (;;) {
    const s = mark("settle", 0); hist.push(s.MB);
    const last = hist.slice(-3);
    if (Date.now() - start >= 30000 && last.length === 3 && (Math.max(...last) - Math.min(...last)) / Math.max(...last) < 0.01) break;
    if (Date.now() - start > 150000) { events.push({ t_ms: Date.now() - t0, name: "settle_cap_reached" }); break; }
    await sleep(10000);
  }
  mark("baseline_settled", 0);
}
const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname === "/config") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ cycles, mode })); }
  const n = u.searchParams.get("name"); const i = +u.searchParams.get("i") || 0;
  if (n === "ready") { readyPolls.push({ t_ms: Date.now() - t0, settled }); return res.end(settled ? "yes" : "no"); } // short poll: a >30 s fetch reply would let Chrome kill the service worker
  events.push({ t_ms: Date.now() - t0, name: n, i, ...Object.fromEntries([...u.searchParams].filter(([k]) => !["name", "i"].includes(k))) });
  if (n === "installed") settle().then(() => { settled = true; });
  else if (n === "cycle_start") mark("pre", i);
  else if (n === "created") mark("loaded", i);
  else if (n === "analysis_mid") mark("peak", i);
  else if (n === "closed") for (const s of [0, 10, 20, 30, 45]) setTimeout(() => mark(`post_+${s}s`, i), s * 1000);
  res.end("ok"); // reply only after any sample above completed
  if (n === "finished") setTimeout(() => finish(), 50000);
}).listen(PORT, "127.0.0.1");
const guard = setTimeout(() => { console.log("TIMEOUT"); finish(1); }, 200000 + (cycles + 2) * 90000);
function finish(code = 0) {
  clearTimeout(guard);
  const ver = (c) => { try { return execSync(c).toString().trim(); } catch { return "unknown"; } };
  fs.writeFileSync(outFile, JSON.stringify({
    harness: "run_v2.mjs v2", mode, cycles, headed, chromium: `Chrome for Testing (playwright ${ver("node -p \"require('playwright/package.json').version\"")})`,
    host: { arch: os.arch(), cpu: os.cpus()[0].model, cores: os.cpus().length, mem_gb: Math.round(os.totalmem() / 2 ** 30), os: ver("sw_vers -productVersion"), node: process.version, load_at_end: os.loadavg() },
    events, ready_polls: readyPolls.slice(0, 50), samples,
  }, null, 1));
  const byI = {}; for (const s of samples) (byI[s.i] ??= {})[s.name] = s.MB;
  console.log(JSON.stringify(byI)); p.kill(); srv.close(); fs.rmSync(prof, { recursive: true, force: true }); process.exit(code);
}
