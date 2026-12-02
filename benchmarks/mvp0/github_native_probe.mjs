// GitHub native code navigation probe on a PUBLIC pinned file, no login, no extension.
// usage: node github_native_probe.mjs <out dir>
import { chromium } from "playwright"; import fs from "node:fs"; import path from "node:path";
const outDir = path.resolve(process.argv[2]); fs.mkdirSync(outDir, { recursive: true });
const REF = process.argv[3] ?? "c3364059663df1ddce32799d6b1922af89a345f6"; // pass "main" to test the default-branch URL
const SHA = "c3364059663df1ddce32799d6b1922af89a345f6", REPO = "pallets-eco/blinker";
const cases = [
  { id: "py.super_init", file: "src/blinker/base.py", line: 473, token: "__init__", nth: 0, expectDef: "src/blinker/base.py:73", note: "super().__init__(doc) in NamedSignal -> Signal.__init__ (name-based search would also hit NamedSignal.__init__ and Symbol.__init__)" },
  { id: "py.self_connect", file: "src/blinker/base.py", line: 162, token: "connect", nth: 0, expectDef: "src/blinker/base.py:91", note: "self.connect(...) -> Signal.connect (not connect_via/connected_to)" },
  { id: "py.import_Signal", file: "src/blinker/__init__.py", line: 7, token: "Signal", nth: 0, expectDef: "src/blinker/base.py:24", note: "cross-file import of class Signal (NamedSignal also contains 'Signal')" },
  { id: "py.NamedSignal_call", file: "src/blinker/base.py", line: 494, token: "NamedSignal", nth: 0, expectDef: "src/blinker/base.py:464", note: "constructor call inside Namespace.signal" },
];
const browser = await chromium.launch(); const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
const results = [];
for (const c of cases) {
  const page = await ctx.newPage();
  await page.goto(`https://github.com/${REPO}/blob/${REF}/${c.file}#L${c.line}`, { waitUntil: "load" });
  await page.waitForTimeout(4000);
  const pos = await page.evaluate(({ line, token, nth }) => {
    const row = document.querySelector(`#LC${line}`) ?? [...document.querySelectorAll("[data-line-number]")].find((e) => e.getAttribute("data-line-number") == line);
    if (!row) return { err: "line element not found" };
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT); let n, seen = 0;
    while ((n = walker.nextNode())) { const re = new RegExp("(?<![\\w$])" + token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w$])", "g"); for (const m of n.textContent.matchAll(re)) { if (seen++ === nth) { const r = document.createRange(); r.setStart(n, m.index + 1); r.setEnd(n, m.index + 2); const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } } }
    return { err: "token not found in line text: " + row.textContent.slice(0, 80) };
  }, c);
  const rec = { ...c };
  if (pos.err) rec.error = pos.err;
  else {
    const t0 = Date.now(); await page.mouse.click(pos.x, pos.y);
    await page.waitForTimeout(6000);
    rec.panelText = await page.evaluate(() => { const el = document.querySelector('[data-testid="symbols-pane"], [aria-label*="ymbol" i], #symbols-pane') ?? document.querySelector("aside"); return (el?.innerText ?? "NO PANEL").slice(0, 1500); });
    rec.urlAfter = page.url(); rec.waitedMs = Date.now() - t0;
    await page.screenshot({ path: path.join(outDir, `${c.id}.png`) });
  }
  results.push(rec); await page.close();
}
fs.writeFileSync(path.join(outDir, "github_native.json"), JSON.stringify(results, null, 1));
for (const r of results) console.log(r.id, "|", r.error ?? r.panelText.replace(/\n+/g, " ⏎ ").slice(0, 400));
await browser.close();
