// usage: node run_coldclick.mjs <ext dir> <index dir> <idle_ms> [out.json for the collector payload]  — real extension, NO debugger attached.
import http from "node:http"; import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { chromium } from "playwright";
const [ext, idx, idle] = process.argv.slice(2).map((v, i) => (i < 2 ? path.resolve(v) : v)); const PORT = 47832;
const shards = JSON.parse(fs.readFileSync(path.join(idx, "shards.json"), "utf8"));
const file = Object.keys(shards).find((f) => shards[f].length > 40); const pos = shards[file][0];
const srv = http.createServer((req, res) => {
  if (req.url === "/shards.json") { res.setHeader("content-type", "application/json"); return fs.createReadStream(path.join(idx, "shards.json")).pipe(res); }
  if (req.url === "/config") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ idle: +idle, file, pos })); }
  if (req.url.startsWith("/page")) { res.setHeader("content-type", "text/html"); return res.end("<html><body>probe page</body></html>"); }
  let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { console.log(req.url, b); res.end("ok"); if (req.url === "/report") { clearTimeout(guard); if (process.argv[5]) fs.writeFileSync(process.argv[5], b); setTimeout(() => { p.kill(); srv.close(); }, 300); } });
}).listen(PORT, "127.0.0.1");
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "cb-cc-"));
const exe = chromium.executablePath();
const p = spawn(exe, ["--headless=new", `--user-data-dir=${prof}`, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-first-run", "--disable-features=DisableLoadExtensionCommandLineSwitch", "about:blank"], { stdio: "ignore" });
const guard = setTimeout(() => { console.log("TIMEOUT"); p.kill(); srv.close(); process.exit(1); }, +idle + 60000);
