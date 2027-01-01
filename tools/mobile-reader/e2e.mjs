// End-to-end check of the built reader: node tools/mobile-reader/e2e.mjs [--engine chrome|webkit|all] [--dist <dir>]
//  chrome : Chrome for Testing, throw-away profile, phone viewport + touch EMULATION over CDP (desktop Chrome, NOT WebKit, NOT a phone).
//  webkit : Playwright WebKit (cached, offline), iPhone 13 descriptor: WEBKIT-SIMULATED (a WebKit engine on macOS, NOT iOS, NOT a phone).
// Physical iPhone Safari is NOT_RUN by construction. Exit 0 only if every check of every selected engine passed.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp } from "../chrome-e2e/cdp.mjs";
import { serve } from "./serve.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const dist = path.resolve(arg("--dist", path.join(here, "dist")));
const which = arg("--engine", "all");
const CHROME = `${os.homedir()}/.cache/puppeteer/chrome/mac_arm-152.0.7977.75/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const PW_CORE =
  process.env.PLAYWRIGHT_CORE ?? `${os.homedir()}/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core`; // 1.64.0 <-> webkit-2370
const REV = "6b41670516ed8e8b738612f60491995470aa63b3";
const PY_REV = "36ef51d6a5a55e0eca077b58695390d041061bd4"; // hukkin/tomli 2.0.1
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function chromeDriver() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-reader-chrome-"));
  const proc = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  const [port, wsPath] = fs.readFileSync(portFile, "utf8").trim().split("\n");
  const cdp = await Cdp.connect(`ws://127.0.0.1:${port}${wsPath}`);
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (m, p) => cdp.send(m, p, sessionId, 20_000);
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  return {
    label: "CHROME-EMULATED (Chrome for Testing 152, viewport 390x844 + touch emulation; not WebKit, not a phone)",
    goto: (url) => send("Page.navigate", { url }),
    evaluate: async (expression) =>
      (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value,
    tap: async (x, y) => {
      await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
      await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    },
    swipe: async () =>
      send("Input.synthesizeScrollGesture", { x: 200, y: 400, yDistance: -200, gestureSourceType: "touch" }),
    close: async () => {
      cdp.close();
      proc.kill();
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // Chrome may still be flushing
    },
  };
}

async function webkitDriver() {
  const { webkit, devices } = createRequire(import.meta.url)(PW_CORE);
  const browser = await webkit.launch();
  const page = await (await browser.newContext({ ...devices["iPhone 13"] })).newPage();
  return {
    label: "WEBKIT-SIMULATED (Playwright WebKit 2370 on macOS, iPhone 13 descriptor; not iOS, not a phone)",
    goto: (url) => page.goto(url),
    evaluate: (expression) => page.evaluate(expression),
    tap: (x, y) => page.touchscreen.tap(x, y),
    swipe: null,
    close: () => browser.close(),
  };
}

function helpers(d) {
  const ev = d.evaluate;
  const until = async (expr, ms = 10_000) => {
    for (let t = 0; t < ms; t += 100) {
      if (await ev(expr).catch(() => false)) return true;
      await sleep(100);
    }
    return false;
  };
  const tap = async (sel) => {
    const p = await ev(
      `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; if (e.closest('#sheet')) e.scrollIntoView({block:'nearest'}); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; })()`,
    );
    if (p === null) throw new Error(`no element ${sel}`);
    await d.tap(p.x, p.y);
    await sleep(250);
    return p;
  };
  const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
  const scrollY = () => ev("Math.round(window.scrollY)");
  return { ev, until, tap, text, scrollY };
}

async function scenario(d, base, results) {
  const check = (id, ok, detail) => results.push({ id, ok: Boolean(ok), detail: String(detail) });
  const { ev, until, tap, text, scrollY } = helpers(d);

  await d.goto(`${base}/`);
  check("load", await until("document.body?.dataset.ready === '1'"), "reader ready");
  check("pinned-revision-shown", (await text("#repo")) === "developit/mitt @ 6b41670516ed", await text("#repo"));
  check(
    "viewport-meta",
    await ev(`document.querySelector('meta[name=viewport]').content.includes('width=device-width')`),
    "width=device-width",
  );
  check(
    "native-scroll-and-selection",
    await ev(
      `(() => { const s = getComputedStyle(document.querySelector('#code')); return (s.userSelect === 'text' || s.webkitUserSelect === 'text') && s.touchAction === 'auto' && getComputedStyle(document.body).touchAction === 'auto'; })()`,
    ),
    "user-select:text, touch-action:auto",
  );
  if (d.swipe) {
    await d.swipe();
    await sleep(500);
    check("touch-swipe-scrolls-page", (await scrollY()) > 50, `scrollY=${await scrollY()}`);
    check("swipe-did-not-open-sheet", await ev("document.querySelector('#sheet').hidden"), "sheet hidden");
    await ev("window.scrollTo(0, 0)");
  }
  await ev("window.scrollTo(0, 150)");
  const y0 = await scrollY();
  await tap(
    '.tok[data-line="12"][data-start="' +
      (await ev(
        `[...document.querySelectorAll('.tok[data-line="12"]')].find(t => t.textContent === 'Handler').dataset.start`,
      )) +
      '"]',
  );
  // CIB-260: code lines are compact (line-height ~1.4); a tap still lands on the symbol itself, which is what opens the sheet.
  const ratio = await ev(
    "(() => { const s = getComputedStyle(document.querySelector('#L12')); return parseFloat(s.lineHeight) / parseFloat(s.fontSize); })()",
  );
  check("compact-line-height-1.35-1.45", ratio >= 1.35 && ratio <= 1.45, `line-height/font-size ${ratio.toFixed(2)}`);
  check(
    "definition-of-Handler",
    (await text("#sheet-note")) === "Definition: src/index.ts:5",
    await text("#sheet-note"),
  );
  await tap("#go-def");
  check(
    "go-to-definition",
    await ev("document.querySelector('#L5').classList.contains('target') && !document.querySelector('#back').disabled"),
    `L5 target, y=${await scrollY()}`,
  );
  await tap("#back");
  check("back-restores-scroll", (await scrollY()) === y0, `before ${y0}, after ${await scrollY()}`);
  check(
    "back-restores-token",
    await ev("!!document.querySelector('#L12 .tok.sel') && document.querySelector('#back').disabled"),
    "token marked, Back disabled",
  );
  await tap("#L12 .tok.sel");
  await tap("#show-usages");
  const label = await text("#show-usages");
  const rows = await ev("[...document.querySelectorAll('#usages .usage')].map(b => b.textContent.split('  ')[0])");
  check(
    "usages-list",
    label === "Usages (4)" &&
      JSON.stringify(rows) ===
        JSON.stringify(["src/index.ts:12", "src/index.ts:26", "src/index.ts:31", "src/index.ts:50"]),
    `${label} ${JSON.stringify(rows)}`,
  );
  await tap("#usages .usage:nth-child(4)");
  check(
    "usage-jump",
    (await ev("document.querySelector('#L50').classList.contains('target')")) && (await scrollY()) !== y0,
    `y=${await scrollY()}`,
  );
  await tap("#back");
  check(
    "back-after-usage",
    (await scrollY()) === y0 && (await ev("!!document.querySelector('#L12 .tok.sel')")),
    `y=${await scrollY()}`,
  );
}

// The Python set (hukkin/tomli, EXPERIMENTAL): definitions and usages the real Python indexer wrote at build time.
async function pythonScenario(d, base, results) {
  const check = (id, ok, detail) => results.push({ id, ok: Boolean(ok), detail: String(detail) });
  const { ev, until, tap, text, scrollY } = helpers(d);
  await d.goto(`${base}/?set=tomli`);
  check("py-load", await until("document.body?.dataset.ready === '1'"), "reader ready");
  check("py-pinned-revision-shown", (await text("#repo")) === "hukkin/tomli @ 36ef51d6a5a5", await text("#repo"));
  check(
    "py-experimental-notice",
    await ev(
      "!document.querySelector('#notice').hidden && /Experimental/.test(document.querySelector('#notice').textContent) && /incomplete/.test(document.querySelector('#notice').textContent)",
    ),
    await text("#notice"),
  );
  check(
    "py-file-menu",
    (await ev("[...document.querySelector('#file').options].map(o => o.value).join(',')")) ===
      "src/tomli/__init__.py,src/tomli/_parser.py,src/tomli/_re.py,src/tomli/_types.py",
    await ev("document.querySelector('#file').value"),
  );
  const startOf = (line, name) =>
    ev(
      `[...document.querySelectorAll('.tok[data-line="${line}"]')].find(t => t.textContent === ${JSON.stringify(name)}).dataset.start`,
    );
  // Bring the line into view the way a reader would (scroll), then tap the token.
  const view = async (line) => {
    await ev(`document.querySelector('#L${line}').scrollIntoView({ block: 'center' })`);
    await sleep(150);
    return scrollY();
  };
  const y0 = await view(111);
  await tap(`.tok[data-line="111"][data-start="${await startOf(111, "create_list_rule")}"]`);
  check(
    "py-definition",
    (await text("#sheet-note")) === "Definition: src/tomli/_parser.py:302",
    await text("#sheet-note"),
  );
  check(
    "py-sheet-says-experimental",
    await ev("/Experimental/.test(document.querySelector('#sheet-experimental')?.textContent ?? '')"),
    "sheet footnote",
  );
  await tap("#go-def");
  check(
    "py-go-to-definition",
    await ev(
      "document.querySelector('#L302').classList.contains('target') && !document.querySelector('#back').disabled",
    ),
    `L302 target, y=${await scrollY()}`,
  );
  await tap("#back");
  check(
    "py-back-restores-scroll-and-token",
    (await scrollY()) === y0 && (await ev("!!document.querySelector('#L111 .tok.sel')")),
    `before ${y0}, after ${await scrollY()}`,
  );
  await tap(`.tok[data-line="111"][data-start="${await startOf(111, "out")}"]`);
  await tap("#show-usages");
  const label = await text("#show-usages");
  const rows = await ev("[...document.querySelectorAll('#usages .usage')].map(b => b.textContent.split('  ')[0])");
  check(
    "py-usages-list-not-claimed-complete",
    label === "Usages (5, may be incomplete)" &&
      JSON.stringify(rows) === JSON.stringify([102, 109, 111, 113, 132].map((n) => `src/tomli/_parser.py:${n}`)),
    `${label} ${JSON.stringify(rows)}`,
  );
  await tap("#usages .usage:nth-child(5)");
  check(
    "py-usage-jump",
    (await ev("document.querySelector('#L132').classList.contains('target')")) && (await scrollY()) !== y0,
    `y=${await scrollY()}`,
  );
  await tap("#back");
  check(
    "py-back-after-usage",
    (await scrollY()) === y0 && (await ev("!!document.querySelector('#L111 .tok.sel')")),
    `y=${await scrollY()}`,
  );
  // Across files: ParseFloat (line 57 of _parser.py) is declared in _types.py; going there and back restores the reader.
  await view(57);
  await tap(`.tok[data-line="57"][data-start="${await startOf(57, "ParseFloat")}"]`);
  check(
    "py-cross-file-definition",
    (await text("#sheet-note")) === "Definition: src/tomli/_types.py:8",
    await text("#sheet-note"),
  );
  await tap("#go-def");
  check(
    "py-cross-file-jump",
    await ev(
      "document.querySelector('#file').value === 'src/tomli/_types.py' && document.querySelector('#L8').classList.contains('target')",
    ),
    await ev("document.querySelector('#file').value"),
  );
  await tap("#back");
  check(
    "py-cross-file-back",
    await ev(
      "document.querySelector('#file').value === 'src/tomli/_parser.py' && !!document.querySelector('#L57 .tok.sel')",
    ),
    await ev("document.querySelector('#file').value"),
  );
  // A builtin/stdlib name is labelled, never navigated.
  await view(53);
  await tap(`.tok[data-line="53"][data-start="${await startOf(53, "ValueError")}"]`);
  check(
    "py-external-not-navigable",
    (await text("#sheet-note")) === "Defined in a library outside this repository." &&
      (await ev("!document.querySelector('#go-def')")),
    await text("#sheet-note"),
  );
}

// The repository selector: default URL is mitt and stays mitt; choosing a set changes only the data set shown.
async function selectorScenario(d, base, results) {
  const check = (id, ok, detail) => results.push({ id, ok: Boolean(ok), detail: String(detail) });
  const { ev, until, text } = helpers(d);
  const choose = (id) =>
    ev(
      `(() => { const s = document.querySelector('#set'); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change')); })()`,
    );
  await d.goto(`${base}/`);
  await until("document.body?.dataset.ready === '1'");
  check(
    "selector-options",
    (await ev("[...document.querySelector('#set').options].map(o => o.value + ':' + o.selected).join(',')")) ===
      "mitt:true,tomli:false",
    await ev("[...document.querySelector('#set').options].map(o => o.value + ':' + o.selected).join(',')"),
  );
  check(
    "selector-default-has-no-python-notice",
    await ev("document.querySelector('#notice').hidden"),
    "notice hidden on mitt",
  );
  await choose("tomli");
  check(
    "selector-switches-to-python",
    await until(
      "document.body?.dataset.ready === '1' && document.querySelector('#repo').textContent === 'hukkin/tomli @ 36ef51d6a5a5' && location.search === '?set=tomli'",
    ),
    `${await text("#repo")} ${await ev("location.search")}`,
  );
  await choose("mitt");
  check(
    "selector-switches-back-to-mitt",
    await until(
      "document.body?.dataset.ready === '1' && document.querySelector('#repo').textContent === 'developit/mitt @ 6b41670516ed' && location.search === ''",
    ),
    `${await text("#repo")} [${await ev("location.search")}]`,
  );
}

async function staleScenario(d, base, results, tomli = false) {
  const p = tomli ? "py-" : "";
  const shownRev = (tomli ? PY_REV : REV).slice(0, 12);
  const check = (id, ok, detail) => results.push({ id: p + id, ok: Boolean(ok), detail: String(detail) });
  await d.goto(`${base}/${tomli ? "?set=tomli" : ""}`);
  for (let i = 0; i < 100 && !(await d.evaluate("document.body?.dataset.ready === '1'").catch(() => false)); i++)
    await sleep(100);
  const msg = await d.evaluate(
    "document.querySelector('#status').hidden ? null : document.querySelector('#status').textContent",
  );
  check(
    "stale-refused-visibly",
    msg === `Refused: result is for revision ${"f".repeat(12)}, this view shows ${shownRev}.`,
    msg,
  );
  const [line, name] = tomli ? [111, "create_list_rule"] : [12, "Handler"];
  await d.evaluate(`document.querySelector('#L${line}').scrollIntoView({ block: 'center' })`);
  const pos = await d.evaluate(
    `(() => { const r = [...document.querySelectorAll('.tok[data-line="${line}"]')].find(t => t.textContent === ${JSON.stringify(name)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  await d.tap(pos.x, pos.y);
  await sleep(300);
  check(
    "stale-shows-no-definition",
    await d.evaluate("document.querySelector('#sheet').hidden && !document.querySelector('#go-def')"),
    "sheet hidden, no Go to definition",
  );
}

async function runEngine(make) {
  const results = [];
  const seen = new Set();
  const track = (s) => {
    const orig = s.listeners("request")[0];
    s.removeAllListeners("request");
    s.on("request", (req, res) => {
      seen.add(new URL(req.url, "http://x").pathname);
      orig(req, res);
    });
    return s;
  };
  const good = track(await serve(dist, 0));
  const stale = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-reader-stale-"));
  fs.cpSync(dist, stale, { recursive: true });
  for (const f of ["data.json", "data-tomli.json"]) {
    const data = JSON.parse(fs.readFileSync(path.join(stale, f), "utf8"));
    data.revision = "f".repeat(40);
    fs.writeFileSync(path.join(stale, f), JSON.stringify(data));
  }
  const bad = await serve(stale, 0);
  const d = await make();
  try {
    await scenario(d, `http://127.0.0.1:${good.address().port}`, results);
    results.push({
      id: "default-url-loads-only-mitt-data",
      ok: !seen.has("/data-tomli.json"),
      detail: [...seen].join(" "),
    });
    await pythonScenario(d, `http://127.0.0.1:${good.address().port}`, results);
    await selectorScenario(d, `http://127.0.0.1:${good.address().port}`, results);
    results.push({
      id: "only-static-requests",
      ok: [...seen].every((p) => ["/", "/reader.js", "/data.json", "/data-tomli.json", "/favicon.ico"].includes(p)),
      detail: [...seen].join(" "),
    });
    await staleScenario(d, `http://127.0.0.1:${bad.address().port}`, results);
    await staleScenario(d, `http://127.0.0.1:${bad.address().port}`, results, true);
  } catch (e) {
    results.push({
      id: "scenario-error",
      ok: false,
      detail: String(e.stack ?? e)
        .split("\n")
        .slice(0, 3)
        .join(" | "),
    });
  } finally {
    await d.close();
    good.close();
    bad.close();
    fs.rmSync(stale, { recursive: true, force: true });
  }
  console.log(`\n== ${d.label}`);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.id}  ${r.detail}`);
  return results;
}

let failed = 0;
for (const [name, make] of [
  ["chrome", chromeDriver],
  ["webkit", webkitDriver],
]) {
  if (which !== "all" && which !== name) continue;
  const res = await runEngine(make);
  failed += res.filter((r) => !r.ok).length;
  console.log(`${name}: ${res.length - res.filter((r) => !r.ok).length}/${res.length} passed`);
}
console.log("physical iPhone Safari: NOT_RUN (ready for a device check only)");
process.exit(failed === 0 ? 0 : 1);
