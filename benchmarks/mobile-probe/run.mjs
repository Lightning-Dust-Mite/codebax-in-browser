// Runs the probe in locally INSTALLED Playwright engines only (never downloads a browser).
// Usage: node run.mjs [--engines chromium,webkit,firefox] [--out-dir results] [--port 9500-9599]
//   [--executable-path <system chromium/Chrome binary>] [--cdp-emulation]   (the last two: single chromium run only)
// Results are desktop-proxy evidence: never mobile evidence.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildLaunchOptions, CDP_EMULATION, describeRun, parsePort } from "./run-options.mjs";
import { CSP_VARIANTS, startServer } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cache = join(homedir(), ".cache", "codebax-toolchain");
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(cache, "browsers");
const require = createRequire(import.meta.url);
const core = require("./probe-core.js");
let pw;
try {
  pw = createRequire(join(cache, "bench", "node_modules", "x.js"))("playwright");
} catch (e) {
  console.error(`Playwright not found in ${join(cache, "bench", "node_modules")} (${e.code || e.message}). Nothing was downloaded; install it there or fix the path.`);
  process.exit(2);
}

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const engines = arg("engines", "chromium,webkit,firefox").split(",");
const outDir = arg("out-dir", join(here, "results"));
const hasFlag = (n) => process.argv.includes(`--${n}`);
const executablePath = arg("executable-path");
const cdpEmulation = hasFlag("cdp-emulation");
if (cdpEmulation && !(engines.length === 1 && engines[0] === "chromium")) {
  console.error("--cdp-emulation requires --engines chromium");
  process.exit(2);
}
let launchOptions;
let serverPort;
try {
  launchOptions = buildLaunchOptions({ executablePath, engines });
  serverPort = parsePort(arg("port"));
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
const date = new Date().toISOString().slice(0, 10);

await mkdir(outDir, { recursive: true });
const { server, port } = await startServer({ port: serverPort });
const summary = [];
try {
  for (const name of engines) {
    const type = pw[name];
    const exe = executablePath ?? type?.executablePath?.();
    if (!exe || !existsSync(exe)) {
      summary.push({ engine: name, status: "NOT_RUN", reason: "browser not installed locally (not downloaded)" });
      continue;
    }
    let browser;
    try {
      browser = await type.launch(launchOptions);
    } catch (e) {
      summary.push({ engine: name, status: "ERROR", reason: `launch failed: ${e.message.split("\n")[0]}` });
      continue;
    }
    try {
      const runs = [];
      const failedVariants = [];
      for (const variant of Object.keys(CSP_VARIANTS)) {
        let ctx;
        try {
          ctx = await browser.newContext();
          const page = await ctx.newPage();
          if (cdpEmulation) {
            const cdp = await ctx.newCDPSession(page);
            await cdp.send("Emulation.setCPUThrottlingRate", { rate: CDP_EMULATION.cpuThrottlingRate });
            await cdp.send("Network.enable");
            await cdp.send("Network.emulateNetworkConditions", CDP_EMULATION.network);
            await cdp.send("Emulation.setDeviceMetricsOverride", CDP_EMULATION.deviceMetrics);
            await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: CDP_EMULATION.touch });
          }
          await page.goto(`http://127.0.0.1:${port}/probe.html?variant=${variant}`);
          await page.waitForFunction(() => globalThis.__probeResult, null, { timeout: 15000 });
          runs.push(await page.evaluate(() => globalThis.__probeResult));
        } catch (e) {
          failedVariants.push({ variant, status: "ERROR", reason: e.message.split("\n")[0] });
        } finally {
          await ctx?.close().catch(() => {});
        }
      }
      if (runs.length === 0) {
        summary.push({ engine: name, status: "ERROR", reason: "no variant produced a report", failedVariants });
        continue;
      }
      const file = {
        schema: core.FILE_SCHEMA,
        environment: "desktop-proxy",
        engine: name,
        browserVersion: browser.version(),
        headless: true,
        ...describeRun({ executablePath, cdpEmulation }),
        date,
        note: "Desktop engine run under Playwright. This is NOT mobile evidence and NOT product support.",
        failedVariants,
        runs,
      };
      const v = core.validateResultFile(file);
      const path = join(outDir, executablePath || cdpEmulation ? `${name}-${browser.version()}${cdpEmulation ? "-cdp-emulated" : ""}-${date}.json` : `${name}-${date}.json`);
      await writeFile(path, `${JSON.stringify(file, null, 2)}\n`);
      summary.push({ engine: name, status: v.ok ? "RAN" : "INVALID", errors: v.errors, failedVariants, path });
    } finally {
      await browser.close().catch(() => {});
    }
  }
} finally {
  server.close();
  console.log(JSON.stringify(summary, null, 2));
}
if (summary.some((s) => s.status === "INVALID" || s.status === "ERROR")) process.exitCode = 1;
