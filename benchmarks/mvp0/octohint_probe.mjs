// Probe: does a built Octohint extension navigate on a public GitHub file? No login, public page only.
// usage: node octohint_probe.mjs <extension dir> <out dir>   (PLAYWRIGHT_BROWSERS_PATH, NODE_PATH set by caller)
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const [extDir, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const URL = "https://github.com/pd4d10/octohint/blob/3682a1ccd74447e69fc70d7df0cdbfcb81044fb7/src/services/typescript.ts";
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cb-probe-"));
const ctx = await chromium.launchPersistentContext(userData, {
  headless: false,
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, "--headless=new"],
  viewport: { width: 1400, height: 900 },
});
const page = await ctx.newPage();
const log = [];
page.on("console", (m) => log.push(`${m.type()}: ${m.text().slice(0, 200)}`));
await page.goto(URL, { waitUntil: "load" });
await page.waitForTimeout(6000);
const info = await page.evaluate(() => {
  const want = "extends BaseService";
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n, found = null;
  while ((n = walker.nextNode())) {
    const i = n.textContent.indexOf("BaseService");
    if (i >= 0 && n.textContent.length < 40) {
      const r = document.createRange();
      r.setStart(n, i + 2); r.setEnd(n, i + 6);
      const b = r.getBoundingClientRect();
      if (b.width > 0) found = { x: b.x + b.width / 2, y: b.y + b.height / 2, text: n.textContent }; // keep LAST occurrence (usage on `extends`, not the import)
    }
  }
  return found;
});
fs.writeFileSync(path.join(outDir, "probe.json"), JSON.stringify({ target: info }, null, 1));
let result = { target: info };
if (info) {
  await page.mouse.move(info.x, info.y);
  await page.waitForTimeout(8000);
  await page.screenshot({ path: path.join(outDir, "octohint-hover.png") });
  const before = page.url();
  await page.keyboard.down("Meta");
  await page.mouse.click(info.x, info.y);
  await page.keyboard.up("Meta");
  await page.waitForTimeout(15000);
  result = { ...result, before, after: page.url(), navigated: page.url() !== before };
  await page.screenshot({ path: path.join(outDir, "octohint-after-click.png") });
}
result.extensionServiceWorkers = ctx.serviceWorkers().map((w) => w.url());
result.consoleTail = log.slice(-8);
fs.writeFileSync(path.join(outDir, "probe.json"), JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
await ctx.close();
