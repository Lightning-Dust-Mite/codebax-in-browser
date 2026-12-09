// Runs the probe in a STOCK desktop Firefox through geckodriver (WebDriver classic). Free, no browser download.
// Usage: node run-webdriver.mjs --firefox <Firefox.app/Contents/MacOS/firefox> --geckodriver <path> [--out-dir dir]
// Uses a scratch profile in a fresh temp dir and its own loopback ports. Results are desktop-proxy evidence only.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir, release, platform, arch } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CSP_VARIANTS, startServer } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const core = createRequire(import.meta.url)("./probe-core.js");
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const firefox = arg("firefox");
const gecko = arg("geckodriver");
const outDir = arg("out-dir", join(here, "results"));
if (!firefox || !gecko) {
  console.error("--firefox and --geckodriver are required");
  process.exit(2);
}
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const date = new Date().toISOString().slice(0, 10);
const scratch = await mkdtemp(join(tmpdir(), "cib63-ff-"));
const gdPort = await freePort();
const gd = spawn(gecko, ["--port", String(gdPort), "--host", "127.0.0.1"], { stdio: "ignore" });
const base = `http://127.0.0.1:${gdPort}`;
const wd = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (j.value?.error) throw new Error(`${j.value.error}: ${j.value.message}`);
  return j.value;
};
const { server, port } = await startServer();
let sid;
let exit = 0;
try {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await (await fetch(`${base}/status`)).json()).value) break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const profile = join(scratch, "profile");
  await mkdir(profile);
  const sess = await wd("POST", "/session", {
    capabilities: {
      alwaysMatch: {
        browserName: "firefox",
        "moz:firefoxOptions": { binary: firefox, args: ["-headless", "-profile", profile] },
      },
    },
  });
  sid = sess.sessionId;
  const browserVersion = sess.capabilities.browserVersion;
  const runs = [];
  const failedVariants = [];
  for (const variant of Object.keys(CSP_VARIANTS)) {
    try {
      await wd("POST", `/session/${sid}/url`, { url: `http://127.0.0.1:${port}/probe.html?variant=${variant}` });
      let res = null;
      for (let i = 0; i < 150 && !res; i++) {
        res = await wd("POST", `/session/${sid}/execute/sync`, { script: "return globalThis.__probeResult || null;", args: [] });
        if (!res) await new Promise((r) => setTimeout(r, 100));
      }
      if (!res) throw new Error("timeout waiting for __probeResult");
      runs.push(res);
    } catch (e) {
      failedVariants.push({ variant, status: "ERROR", reason: String(e.message).split("\n")[0] });
    }
  }
  const file = {
    schema: core.FILE_SCHEMA,
    environment: "desktop-proxy",
    engine: "firefox",
    driver: "geckodriver (WebDriver classic), stock Firefox release build",
    browserVersion,
    platform: `${platform()} ${release()} ${arch()}`,
    headless: true,
    date,
    note: "Stock desktop Firefox run via geckodriver. This is NOT mobile evidence and NOT product support.",
    failedVariants,
    runs,
  };
  const v = core.validateResultFile(file);
  await mkdir(outDir, { recursive: true });
  const path = join(outDir, `firefox-${browserVersion}-${date}.json`);
  await writeFile(path, `${JSON.stringify(file, null, 2)}\n`);
  console.log(JSON.stringify({ engine: "firefox", browserVersion, status: v.ok ? "RAN" : "INVALID", errors: v.errors, failedVariants, path }, null, 2));
  if (!v.ok || runs.length === 0) exit = 1;
} catch (e) {
  console.error(`firefox run failed: ${e.message}`);
  exit = 1;
} finally {
  if (sid) await wd("DELETE", `/session/${sid}`).catch(() => {});
  gd.kill();
  server.close();
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
}
process.exitCode = exit;
