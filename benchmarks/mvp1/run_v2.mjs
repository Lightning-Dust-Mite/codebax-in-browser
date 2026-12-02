// V2 (CIB-20): repeated offscreen analyzer cycles; samples per-process private FOOTPRINT (macOS `footprint`) of the whole browser tree.
// usage: node run_v2.mjs <ext dir with pyright/ copied in> <cycles> <out.json> [headed]
import http from "node:http"; import { spawn, execSync } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { chromium } from "playwright";
const [ext, cyclesArg, outFile, headed] = process.argv.slice(2); const cycles = +cyclesArg; const PORT = 47834;
const exe = chromium.executablePath(); const prof = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v2-"));
const args = [headed ? "--no-first-run" : "--headless=new", `--user-data-dir=${prof}`, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-first-run", "--disable-features=DisableLoadExtensionCommandLineSwitch", "about:blank"];
const p = spawn(exe, args, { stdio: "ignore" });
const UNIT = { KB: 1 / 1024, MB: 1, GB: 1024 };
function descendants() {
  const rows = execSync("ps -axo pid=,ppid=,command=").toString().split("\n").map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], cmd: m[3] }));
  const kids = new Map(); for (const r of rows) (kids.get(r.ppid) ?? kids.set(r.ppid, []).get(r.ppid)).push(r);
  const out = [{ pid: p.pid, cmd: "browser" }]; const st = [p.pid];
  while (st.length) for (const r of kids.get(st.pop()) ?? []) { out.push(r); st.push(r.pid); }
  return out;
}
function footprintMB() {
  let total = 0, procs = 0;
  for (const r of descendants()) {
    try {
      const o = execSync(`footprint -p ${r.pid}`, { timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).toString();
      const m = o.match(/Footprint:\s+([\d.]+)\s+(KB|MB|GB)/); if (m) { total += parseFloat(m[1]) * UNIT[m[2]]; procs++; }
    } catch { /* process exited between ps and footprint */ }
  }
  return { MB: Math.round(total * 10) / 10, procs };
}
const t0 = Date.now(); const samples = [];
const mark = (name, i) => samples.push({ name, i, t_s: Math.round((Date.now() - t0) / 100) / 10, ...footprintMB() });
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname === "/config") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ cycles })); }
  res.end("ok"); const n = u.searchParams.get("name"); const i = +u.searchParams.get("i") || 0;
  if (n === "installed") setTimeout(() => mark("baseline_idle", 0), 4000);
  if (n === "cycle_start") mark("pre", i);
  if (n === "analyzer_done") setTimeout(() => mark("peak", i), 1000);
  if (n === "closed") for (const s of [0, 10, 20, 30, 45]) setTimeout(() => mark(`post_+${s}s`, i), s * 1000);
  if (n === "finished") setTimeout(() => finish(), 50000);
}).listen(PORT, "127.0.0.1");
const guard = setTimeout(() => { console.log("TIMEOUT"); finish(1); }, (cycles + 2) * 70000);
function finish(code = 0) {
  clearTimeout(guard); fs.writeFileSync(outFile, JSON.stringify({ chromium: "Chrome for Testing (playwright 1.57)", headed: !!headed, cycles, samples }, null, 1));
  const byI = {}; for (const s of samples) (byI[s.i] ??= {})[s.name] = s.MB;
  console.log(JSON.stringify(byI)); p.kill(); srv.close(); process.exit(code);
}
