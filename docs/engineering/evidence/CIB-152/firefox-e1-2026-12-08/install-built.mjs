// Gap probe: temporarily installs a built extension directory into real Firefox via geckodriver and prints what Firefox says.
// Usage: node install-built.mjs <firefox-binary> <geckodriver-binary> <extension-dir> <profile-root>
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
const [firefoxBin, geckoBin, extDir, profileRoot] = process.argv.slice(2);
mkdirSync(profileRoot, { recursive: true });
const gecko = spawn(geckoBin, ["--port", "18545", "--profile-root", profileRoot], { stdio: ["ignore", "inherit", "inherit"] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(1500);
const base = "http://127.0.0.1:18545";
const wd = async (m, p, b) => {
  const r = await fetch(base + p, { method: m, headers: { "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  const j = await r.json();
  return { ok: r.ok, value: j.value };
};
const s = await wd("POST", "/session", {
  capabilities: { alwaysMatch: { browserName: "firefox", "moz:firefoxOptions": { binary: firefoxBin, args: ["-headless"], log: { level: "warn" } } } },
});
const sid = s.value.sessionId;
console.log("INSTALL_RESULT", JSON.stringify(await wd("POST", `/session/${sid}/moz/addon/install`, { path: extDir, temporary: true })));
await sleep(3000);
await wd("DELETE", `/session/${sid}`);
gecko.kill("SIGTERM");
