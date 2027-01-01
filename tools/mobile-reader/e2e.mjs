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
      fs.rmSync(profile, { recursive: true, force: true });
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

async function scenario(d, base, results) {
  const check = (id, ok, detail) => results.push({ id, ok: Boolean(ok), detail: String(detail) });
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
  const p = await tap(
    '.tok[data-line="12"][data-start="' +
      (await ev(
        `[...document.querySelectorAll('.tok[data-line="12"]')].find(t => t.textContent === 'Handler').dataset.start`,
      )) +
      '"]',
  );
  const lineH = await ev("Math.round(document.querySelector('#L12').getBoundingClientRect().height)");
  check("tap-row-height>=40px", lineH >= 40, `code line box ${lineH}px, token ${Math.round(p.h)}px`);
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

async function staleScenario(d, base, results) {
  const check = (id, ok, detail) => results.push({ id, ok: Boolean(ok), detail: String(detail) });
  await d.goto(`${base}/`);
  for (let i = 0; i < 100 && !(await d.evaluate("document.body?.dataset.ready === '1'").catch(() => false)); i++)
    await sleep(100);
  const msg = await d.evaluate(
    "document.querySelector('#status').hidden ? null : document.querySelector('#status').textContent",
  );
  check(
    "stale-refused-visibly",
    msg === `Refused: result is for revision ${"f".repeat(12)}, this view shows ${REV.slice(0, 12)}.`,
    msg,
  );
  const p = await d.evaluate(
    `(() => { const r = [...document.querySelectorAll('.tok[data-line="12"]')].find(t => t.textContent === 'Handler').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  await d.tap(p.x, p.y);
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
  const data = JSON.parse(fs.readFileSync(path.join(stale, "data.json"), "utf8"));
  data.revision = "f".repeat(40);
  fs.writeFileSync(path.join(stale, "data.json"), JSON.stringify(data));
  const bad = await serve(stale, 0);
  const d = await make();
  try {
    await scenario(d, `http://127.0.0.1:${good.address().port}`, results);
    results.push({
      id: "only-static-requests",
      ok: [...seen].every((p) => ["/", "/reader.js", "/data.json", "/favicon.ico"].includes(p)),
      detail: [...seen].join(" "),
    });
    await staleScenario(d, `http://127.0.0.1:${bad.address().port}`, results);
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
