// usage: node run_ext_lifecycle.mjs <ext dir> <out.json>  (needs playwright; full Chromium)
import { chromium } from "playwright";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const [ext, outFile] = process.argv.slice(2);
const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "cb-ext-")), { headless: false, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--headless=new"] });
let sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
const id = new URL(sw.url()).host; const res = { extensionId: id };
const TAR = "https://codeload.github.com/pd4d10/octohint/tar.gz/3682a1ccd74447e69fc70d7df0cdbfcb81044fb7";
const page = await ctx.newPage(); await page.goto(`chrome-extension://${id}/page.html`);
res.fromSwFetch = await page.evaluate((u) => new Promise((ok) => chrome.runtime.sendMessage({ type: "fetch", url: u }, ok)), TAR);
Object.assign(res, await page.evaluate((u) => runProbe(u), TAR));
// plain web page origin fetch of the same URL for contrast
const web = await ctx.newPage(); await web.goto("https://github.com/pd4d10/octohint", { waitUntil: "domcontentloaded" });
res.fromGithubPageOriginFetch = await web.evaluate((u) => fetch(u).then((r) => ({ ok: r.ok, status: r.status })).catch((e) => ({ ok: false, error: String(e) })), TAR);
// SW lifetime: record start, wait 45 s idle, ping again
const ping = () => page.evaluate(() => new Promise((ok) => chrome.runtime.sendMessage({ type: "ping" }, ok)));
const p1 = await ping(); await page.waitForTimeout(45000);
const alive = ctx.serviceWorkers().length; const p2 = await ping();
res.swLifetime = { startedFirst: p1.started, startedAfter45sIdle: p2.started, restarted: p1.started !== p2.started, workersListedBeforeSecondPing: alive };
fs.writeFileSync(outFile, JSON.stringify(res, null, 1)); console.log(JSON.stringify(res, null, 1));
await ctx.close();
