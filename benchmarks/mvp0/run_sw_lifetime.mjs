// usage: node run_sw_lifetime.mjs <ext dir> <delay_ms> [out.json for the collector payload]  — Chromium launched WITHOUT any debugger attached (SW idle timers untouched).
import http from "node:http"; import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { chromium } from "playwright";
const [ext, delay] = process.argv.slice(2); const PORT = 47831;
const srv = http.createServer((req, res) => {
  if (req.url === "/config") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ delay: +delay })); }
  let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { console.log(req.url, b); res.end("ok"); if (req.url === "/report") { clearTimeout(guard); if (process.argv[4]) fs.writeFileSync(process.argv[4], b); setTimeout(() => { p.kill(); srv.close(); }, 300); } });
}).listen(PORT, "127.0.0.1");
const p = spawn(chromium.executablePath(), ["--headless=new", `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "cb-sw-"))}`, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-first-run", "--disable-features=DisableLoadExtensionCommandLineSwitch", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
p.stderr.on("data", (d) => { const s = String(d); if (/extension|ERROR|serviceworker|service_worker/i.test(s)) console.log("CHROME:", s.slice(0, 200)); });
const guard = setTimeout(() => { console.log("TIMEOUT"); p.kill(); srv.close(); process.exit(1); }, +delay + 40000);
