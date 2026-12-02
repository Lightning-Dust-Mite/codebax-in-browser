// usage: node run_offscreen_mem.mjs <ext dir> <out.json> — Chrome for Testing, no debugger; samples process-tree RSS at SW-reported phases.
import http from "node:http"; import { spawn, execSync } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { chromium } from "playwright";
const [ext, outFile] = process.argv.slice(2).map((p) => path.resolve(p)); const PORT = 47833;
const marker = "cbxoff" + Date.now();
const p = spawn(chromium.executablePath(), ["--headless=new", `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "cb-off-"))}`, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-first-run", "--disable-features=DisableLoadExtensionCommandLineSwitch", `--cbx-marker=${marker}`, "about:blank"], { stdio: "ignore" });
const rssTree = () => { const rows = execSync("ps -axo pid=,ppid=,rss=").toString().trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number)); const kids = new Map(); for (const [pid, pp, r] of rows) (kids.get(pp) ?? kids.set(pp, []).get(pp)).push([pid, r]); let sum = rows.find((r) => r[0] === p.pid)?.[2] ?? 0; const st = [p.pid]; while (st.length) for (const [pid, r] of kids.get(st.pop()) ?? []) { sum += r; st.push(pid); } return Math.round(sum / 1024); };
const procs = () => execSync("ps -axo pid=,ppid=,rss=,command=").toString().split("\n").filter((l) => l.includes("--type=") && l.includes("Chrome for Testing")).length;
const out = { phases: [] }; const mark = (name) => out.phases.push({ name, MB: rssTree(), childProcs: procs(), t: Date.now() });
const srv = http.createServer((req, res) => { const u = new URL(req.url, "http://x"); res.end("ok"); const n = u.searchParams.get("name"); if (!n) return;
  if (n === "installed") setTimeout(() => mark("idle_after_install_3s"), 2500);
  if (n === "created") mark("offscreen_created");
  if (n === "analyzer_done") setTimeout(() => mark("analyzer_done_+1s"), 1000);
  if (n === "closed") { mark("closed_+0s"); for (let t = 3; t <= 45; t += 3) setTimeout(() => mark("closed_+" + t + "s"), t * 1000); setTimeout(() => { fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); console.log(JSON.stringify(out.phases.map((x) => `${x.name}:${x.MB}MB/${x.childProcs}p`))); p.kill(); srv.close(); }, 46000); } }).listen(PORT, "127.0.0.1");
setTimeout(() => { console.log("TIMEOUT", JSON.stringify(out)); p.kill(); srv.close(); process.exit(1); }, 120000);
