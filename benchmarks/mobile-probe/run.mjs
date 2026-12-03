// Runs the probe in locally INSTALLED Playwright engines only (never downloads a browser).
// Usage: node run.mjs [--engines chromium,webkit,firefox] [--out-dir results]
// Results are desktop-proxy evidence: never mobile evidence.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CSP_VARIANTS, startServer } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cache = join(homedir(), ".cache", "codebax-toolchain");
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(cache, "browsers");
const require = createRequire(import.meta.url);
const core = require("./probe-core.js");
const pw = createRequire(join(cache, "bench", "node_modules", "x.js"))("playwright");

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const engines = arg("engines", "chromium,webkit,firefox").split(",");
const outDir = arg("out-dir", join(here, "results"));
const date = new Date().toISOString().slice(0, 10);

await mkdir(outDir, { recursive: true });
const { server, port } = await startServer();
const summary = [];
try {
  for (const name of engines) {
    const type = pw[name];
    const exe = type?.executablePath?.();
    if (!exe || !existsSync(exe)) {
      summary.push({ engine: name, status: "NOT_RUN", reason: "browser not installed locally (not downloaded)" });
      continue;
    }
    const browser = await type.launch({ headless: true });
    try {
      const runs = [];
      for (const variant of Object.keys(CSP_VARIANTS)) {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        await page.goto(`http://127.0.0.1:${port}/probe.html?variant=${variant}`);
        await page.waitForFunction(() => globalThis.__probeResult, null, { timeout: 15000 });
        runs.push(await page.evaluate(() => globalThis.__probeResult));
        await ctx.close();
      }
      const file = {
        schema: core.FILE_SCHEMA,
        environment: "desktop-proxy",
        engine: name,
        browserVersion: browser.version(),
        headless: true,
        date,
        note: "Desktop engine run under Playwright. This is NOT mobile evidence and NOT product support.",
        runs,
      };
      const v = core.validateResultFile(file);
      const path = join(outDir, `${name}-${date}.json`);
      await writeFile(path, `${JSON.stringify(file, null, 2)}\n`);
      summary.push({ engine: name, status: v.ok ? "RAN" : "INVALID", errors: v.errors, path });
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
console.log(JSON.stringify(summary, null, 2));
if (summary.some((s) => s.status === "INVALID")) process.exitCode = 1;
