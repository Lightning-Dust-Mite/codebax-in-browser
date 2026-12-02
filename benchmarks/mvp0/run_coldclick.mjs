// usage: node run_coldclick.mjs <ext dir> <index dir> <idle_ms>  — real extension, NO debugger attached.
import http from "node:http"; import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { chromium } from "playwright";
const [ext, idx, idle] = process.argv.slice(2).map((v, i) => (i < 2 ? path.resolve(v) : v)); const PORT = 47832;
const shards = JSON.parse(fs.readFileSync(path.join(idx, "shards.json"), "utf8"));
const file = Object.keys(shards).find((f) => shards[f].length > 40); const pos = shards[file][0];
const srv = http.createServer((req, res) => {
  if (req.url === "/shards.json") { res.setHeader("content-type", "application/json"); return fs.createReadStream(path.join(idx, "shards.json")).pipe(res); }
  if (req.url === "/config") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ idle: +idle, file, pos })); }
  if (req.url.startsWith("/page")) { res.setHeader("content-type", "text/html"); return res.end("<html><body>probe page</body></html>"); }
  let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { console.log(req.url, b); res.end("ok"); if (req.url === "/report") setTimeout(() => { p.kill(); srv.close(); }, 300); });
}).listen(PORT, "127.0.0.1");
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "cb-cc-"));
const exe = chromium.executablePath();
const p = spawn(exe, ["--headless=new", `--user-data-dir=${prof}`, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-first-run", "--disable-features=DisableLoadExtensionCommandLineSwitch", "about:blank"], { stdio: "ignore" });
// after the index is installed, open the probe page through the running browser's own startup is not possible headless; use an extension-independent trick: navigate via a second window opened by a tiny helper page
let opened = false; function spawnPage() { if (opened) return; opened = true; spawn(exe, ["--headless=new", `--user-data-dir=${prof}`, `http://127.0.0.1:${PORT}/page?idle=${idle}&file=${encodeURIComponent(file)}&pos=${pos}`], { stdio: "ignore" }); }
setTimeout(() => { console.log("TIMEOUT"); p.kill(); srv.close(); process.exit(1); }, +idle + 60000);
