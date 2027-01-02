// End-to-end check of the built reader: node tools/mobile-reader/e2e.mjs [--engine chrome|webkit|all] [--dist <dir>]
//  chrome : Chrome for Testing, throw-away profile, phone viewport + touch EMULATION over CDP (desktop Chrome, NOT WebKit, NOT a phone).
//  webkit : Playwright WebKit (cached, offline), iPhone 13 descriptor: WEBKIT-SIMULATED (a WebKit engine on macOS, NOT iOS, NOT a phone).
// Physical iPhone Safari is NOT_RUN by construction. Exit 0 only if every check of every selected engine passed.
import { execFileSync, spawn } from "node:child_process";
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
const repoRoot = path.resolve(here, "..", "..");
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
    label:
      "CHROME-EMULATED (Chrome for Testing 152, default viewport 390x844, UX runs 375x812 and 430x932, + touch emulation; not WebKit, not a phone)",
    viewport: (width, height) =>
      send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 3, mobile: true }),
    scheme: (value) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] }),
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
    viewport: (width, height) => page.setViewportSize({ width, height }),
    scheme: (colorScheme) => page.emulateMedia({ colorScheme }),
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
    "py-sheet-says-several-declarations",
    (await text("#sheet-multi")) === "May be one of several declarations.",
    await text("#sheet-multi"),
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
  // Distant jumps must keep working with the new viewer: another file, the same file 4 lines up, and a usage 500+ lines away.
  await view(16);
  await tap(`.tok[data-line="16"][data-start="${await startOf(16, "match_to_datetime")}"]`);
  check(
    "py-distant-definition-in-other-file",
    (await text("#sheet-note")) === "Definition: src/tomli/_re.py:52",
    await text("#sheet-note"),
  );
  await view(26);
  await tap(`.tok[data-line="26"][data-start="${await startOf(26, "ASCII_CTRL")}"]`);
  check(
    "py-ASCII_CTRL-definition-line-22",
    (await text("#sheet-note")) === "Definition: src/tomli/_parser.py:22",
    await text("#sheet-note"),
  );
  await tap("#go-def");
  check(
    "py-ASCII_CTRL-jump-target-22",
    await ev("document.querySelector('#L22').classList.contains('target')"),
    "L22 target",
  );
  await tap("#back");
  await view(27);
  await tap(`.tok[data-line="27"][data-start="${await startOf(27, "ILLEGAL_MULTILINE_BASIC_STR_CHARS")}"]`);
  await tap("#show-usages");
  const far = await ev("[...document.querySelectorAll('#usages .usage')].map(b => b.textContent.split('  ')[0])");
  check("py-ILLEGAL_MULTILINE-usages-include-line-554", far.includes("src/tomli/_parser.py:554"), JSON.stringify(far));
  await tap("#usages .usage:nth-child(2)");
  check(
    "py-usage-jump-to-554",
    await ev("document.querySelector('#L554').classList.contains('target')"),
    `y=${await scrollY()}`,
  );
  await tap("#back");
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

// CIB-260 code-reading UX, per data set x viewport x colour scheme: highlighting, symbol layer, wrap, selectors, sheet, contrast.
const UX_VIEWPORTS = [
  [375, 812],
  [430, 932],
];
const UX_SETS = [
  { id: "mitt", query: "", line: 12, name: "Handler", target: 5, classes: ["kw", "typ", "com", "str", "fn"] },
  {
    id: "tomli",
    query: "?set=tomli",
    line: 111,
    name: "create_list_rule",
    target: 302,
    classes: ["kw", "typ", "com", "str", "num", "fn", "lit"],
  },
];
// Installed in the page: window.__ratio(el) = WCAG contrast of the element's text colour over its composited background.
const RATIO_JS = `(() => {
  const parse = (c) => { const m = /rgba?\\(([^)]+)\\)/.exec(c); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }; };
  const over = (t, u) => ({ r: t.r * t.a + u.r * (1 - t.a), g: t.g * t.a + u.g * (1 - t.a), b: t.b * t.a + u.b * (1 - t.a), a: 1 });
  const bgOf = (el) => { const chain = []; for (let e = el; e; e = e.parentElement) chain.push(e); let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (const e of chain.reverse()) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) bg = over(c, bg); } return bg; };
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  window.__ratio = (el) => { const fg = parse(getComputedStyle(el).color); const bg = bgOf(el); if (!fg) return NaN; const [a, b] = [lum(over(fg, bg)), lum(bg)].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05); };
  window.__bg = (el) => JSON.stringify(bgOf(el));
})()`;

async function uxScenario(d, base, results, set, [w, h], scheme) {
  const P = `ux-${set.id}-${w}-${scheme}-`;
  const check = (id, ok, detail) => results.push({ id: P + id, ok: Boolean(ok), detail: String(detail) });
  const { ev, until, tap, text } = helpers(d);
  await d.viewport(w, h);
  await d.scheme(scheme);
  await d.goto(`${base}/${set.query}`);
  check("load", await until("document.body?.dataset.ready === '1'"), "ready");
  await ev(RATIO_JS);
  check(
    "viewport-and-scheme-applied",
    await ev(
      `innerWidth === ${w} && matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"} && document.documentElement.scrollWidth <= innerWidth`,
    ),
    await ev(
      "[innerWidth + 'px', 'dark=' + matchMedia('(prefers-color-scheme: dark)').matches, 'pageScrollW=' + document.documentElement.scrollWidth].join(' ')",
    ),
  );

  // 1. Real highlighting: every expected class is present, and the colours differ from plain text and from each other.
  const counts = await ev(
    "Object.fromEntries([...new Set([...document.querySelectorAll('#code [class*=t-]')].flatMap(e => [...e.classList].filter(c => c.startsWith('t-'))))].map(c => [c, document.querySelectorAll('#code .' + c).length]))",
  );
  check(
    "highlight-classes-present",
    set.classes.every((c) => counts[`t-${c}`] > 0),
    JSON.stringify(counts),
  );
  const colors = await ev(
    `Object.fromEntries(${JSON.stringify(set.classes)}.map(c => [c, getComputedStyle(document.querySelector('#code .t-' + c)).color]))`,
  );
  const plain = await ev("getComputedStyle(document.querySelector('#code')).color");
  const distinct = new Set([plain, ...Object.values(colors)]).size;
  check(
    "highlight-colours-distinct-from-plain",
    distinct >= set.classes.length,
    `${distinct} colours: ${JSON.stringify(colors)}`,
  );

  // 2. The symbol layer is separate: a background (no underline), and tapping targets only symbol spans.
  const layer = await ev(`(() => {
    const toks = [...document.querySelectorAll('#code .tok')];
    const probe = (c) => { const e = document.createElement('span'); e.className = c; document.querySelector('#code').append(e); const v = getComputedStyle(e).color; e.remove(); return v; };
    const keepsSyntaxColour = toks.slice(0, 400).every((t) => { const c = [...t.classList].find((x) => x.startsWith('t-')); return getComputedStyle(t).color === (c ? probe(c) : getComputedStyle(document.querySelector('#code')).color); });
    const noUnderline = toks.slice(0, 400).every((t) => getComputedStyle(t).textDecorationLine === 'none');
    const tinted = toks.slice(0, 400).every((t) => getComputedStyle(t).backgroundColor !== 'rgba(0, 0, 0, 0)');
    const plainSpansUntinted = [...document.querySelectorAll('#code [class*=t-]:not(.tok)')].slice(0, 400).every((t) => getComputedStyle(t).backgroundColor === 'rgba(0, 0, 0, 0)');
    const tappable = toks.every((t) => t.dataset.line && t.dataset.start !== undefined);
    return { n: toks.length, keepsSyntaxColour, noUnderline, tinted, plainSpansUntinted, tappable };
  })()`);
  check(
    "symbol-layer-separate-from-syntax-layer",
    layer.n > 0 &&
      layer.keepsSyntaxColour &&
      layer.noUnderline &&
      layer.tinted &&
      layer.plainSpansUntinted &&
      layer.tappable,
    JSON.stringify(layer),
  );

  // 3. Wrap toggle: default wraps with no horizontal scroll; off = single-row lines scrolling inside the code box, page never overflows.
  const wrapState = () =>
    ev(`(() => { const c = document.querySelector('#code'); const lh = parseFloat(getComputedStyle(c).lineHeight);
      const rows = [...document.querySelectorAll('#lines .ln')].map((l) => Math.round(l.getBoundingClientRect().height / lh));
      return { wrap: c.classList.contains('wrap'), pressed: document.querySelector('#wrap').getAttribute('aria-pressed'), label: document.querySelector('#wrap').textContent,
        maxRows: Math.max(...rows), hscroll: c.scrollWidth - c.clientWidth, page: document.documentElement.scrollWidth - innerWidth }; })()`);
  const on = await wrapState();
  check(
    "wrap-default-on-no-hscroll",
    on.wrap && on.pressed === "true" && on.maxRows >= 2 && on.hscroll <= 1 && on.page <= 0,
    JSON.stringify(on),
  );
  // Indentation is preserved in both modes: the first code glyph of every indented line sits at the same x with wrap on and off.
  const glyphXs = () =>
    ev(`(() => [...document.querySelectorAll('#lines .ln')].filter((l) => /^[ \\t]+\\S/.test(l.querySelector('.src').textContent)).slice(0, 12).map((l) => {
      const src = l.querySelector('.src'); let pos = src.textContent.search(/\\S/); const w = document.createTreeWalker(src, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { if (pos < n.length) { const r = document.createRange(); r.setStart(n, pos); r.setEnd(n, pos + 1); return Math.round(r.getBoundingClientRect().left * 10) / 10; } pos -= n.length; }
      return -1; }))()`);
  const xsOn = await glyphXs();
  const wrapBtn = await tap("#wrap");
  const xsOff = await glyphXs();
  check(
    "indentation-identical-with-wrap-on-and-off",
    xsOn.length > 0 && xsOn.every((x, i) => x > 0 && Math.abs(x - xsOff[i]) <= 1),
    `on ${JSON.stringify(xsOn)} off ${JSON.stringify(xsOff)}`,
  );
  const off = await wrapState();
  check("wrap-button-touch-size>=44", wrapBtn.h >= 44, `${Math.round(wrapBtn.h)}px`);
  check(
    "wrap-off-single-row-lines-scroll-inside-code",
    !off.wrap &&
      off.pressed === "false" &&
      off.label === "Wrap: off" &&
      off.maxRows === 1 &&
      off.hscroll > 0 &&
      off.page <= 0,
    JSON.stringify(off),
  );
  await tap("#wrap");

  // 4. Selectors: full width, and the chosen value and every option fit without clipping.
  const sel = await ev(`(() => {
    const ctx = document.createElement('canvas').getContext('2d');
    const out = {};
    for (const id of ['set', 'file']) {
      const s = document.getElementById(id); const cs = getComputedStyle(s);
      ctx.font = cs.fontSize + ' ' + cs.fontFamily;
      const room = s.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 30; // native arrow
      const widest = Math.max(...[...s.options].map((o) => ctx.measureText(o.textContent).width));
      out[id] = { width: Math.round(s.getBoundingClientRect().width), room: Math.round(room), widest: Math.round(widest), h: Math.round(s.getBoundingClientRect().height), text: s.selectedOptions[0].textContent };
    }
    const r = document.getElementById('repo'); out.repoClipped = r.scrollWidth > r.clientWidth; return out; })()`);
  check(
    "selectors-full-width-and-readable",
    [sel.set, sel.file].every((s) => s.width >= w - 24 && s.widest <= s.room && s.h >= 44) && !sel.repoClipped,
    JSON.stringify(sel),
  );

  // 5. Experimental caveat: one short collapsed line on Python, absent on TypeScript; the detail is expandable.
  if (set.id === "tomli") {
    const n = await ev(
      "(() => { const e = document.querySelector('#notice'); return { hidden: e.hidden, open: e.open, h: Math.round(e.getBoundingClientRect().height), text: document.querySelector('#notice-summary').textContent }; })()",
    );
    check("caveat-compact-one-line", !n.hidden && !n.open && n.h <= 48 && n.text.length <= 50, JSON.stringify(n));
    await tap("#notice-summary");
    check(
      "caveat-expands",
      await ev(
        "document.querySelector('#notice').open && /incomplete/.test(document.querySelector('#notice-detail').textContent)",
      ),
      "details open",
    );
    await tap("#notice-summary");
  } else {
    check("no-caveat-on-typescript", await ev("document.querySelector('#notice').hidden"), "hidden");
  }

  // 6. Contrast (WCAG AA 4.5:1) of every syntax class, line numbers, repo label, controls, in this scheme.
  const ratios = await ev(`(() => {
    const out = {};
    for (const c of ${JSON.stringify(set.classes)}) out[c] = window.__ratio(document.querySelector('#code .t-' + c));
    out.plainSymbol = window.__ratio(document.querySelector('#code .tok:not([class*=t-])') ?? document.querySelector('#code .tok'));
    out.lineNo = window.__ratio(document.querySelector('#code .no'));
    for (const id of ['repo', 'set', 'file', 'back', 'wrap']) out[id] = window.__ratio(document.getElementById(id));
    if (!document.querySelector('#notice').hidden) out.caveat = window.__ratio(document.querySelector('#notice-summary'));
    return out; })()`);
  const low = Object.entries(ratios).filter(([, v]) => !(v >= 4.5));
  check(
    "contrast-AA-page",
    low.length === 0,
    low.length ? `BELOW 4.5: ${JSON.stringify(low)}` : `min ${Math.min(...Object.values(ratios)).toFixed(2)}`,
  );

  // 7. Sheet: tap a symbol, large close button, contrast, dismiss by button / outside tap / Escape.
  const view = async (line) => {
    await ev(`document.querySelector('#L${line}').scrollIntoView({ block: 'start' })`);
    await ev("window.scrollBy(0, -80)");
    await sleep(150);
  };
  const open = async () => {
    await view(set.line);
    const start = await ev(
      `[...document.querySelectorAll('.tok[data-line="${set.line}"]')].find(t => t.textContent === ${JSON.stringify(set.name)}).dataset.start`,
    );
    await tap(`.tok[data-line="${set.line}"][data-start="${start}"]`);
  };
  await open();
  const close = await ev(
    "(() => { const r = document.querySelector('#sheet-close').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), label: document.querySelector('#sheet-close').getAttribute('aria-label') }; })()",
  );
  check("sheet-close-button>=44px", close.w >= 44 && close.h >= 44 && close.label === "Close", JSON.stringify(close));
  const sheetRatios = await ev(`(() => { const out = {};
    for (const s of ['#sheet-title', '#sheet-note', '#go-def', '#show-usages', '#sheet-close', '#sheet-multi', '#sheet-experimental', '.tok.sel'])
      { const e = document.querySelector(s); if (e) out[s] = window.__ratio(e); } return out; })()`);
  const lowSheet = Object.entries(sheetRatios).filter(([, v]) => !(v >= 4.5));
  check(
    "contrast-AA-sheet-and-selected-symbol",
    lowSheet.length === 0 && Object.keys(sheetRatios).length >= 6,
    lowSheet.length ? `BELOW 4.5: ${JSON.stringify(lowSheet)}` : JSON.stringify(sheetRatios),
  );
  const exp = set.id === "tomli" ? await text("#sheet-experimental") : null;
  check("sheet-caveat-one-short-line", set.id === "tomli" ? exp.length <= 40 : exp === null, String(exp));
  if (set.id !== "tomli")
    check("ts-sheet-has-no-multi-note", !(await ev("!!document.querySelector('#sheet-multi')")), "absent");
  await tap("#sheet-close");
  check("sheet-closes-with-button", await ev("document.querySelector('#sheet').hidden"), "hidden");
  await open();
  // tap outside: a line number that is visible above the sheet
  const outside = await ev(`(() => { const top = document.querySelector('#sheet').getBoundingClientRect().top;
    const e = [...document.querySelectorAll('#lines .no')].find((n) => { const r = n.getBoundingClientRect(); return r.top > 70 && r.bottom < top - 4; });
    if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await d.tap(outside.x, outside.y);
  await sleep(250);
  check("sheet-closes-on-tap-outside", await ev("document.querySelector('#sheet').hidden"), JSON.stringify(outside));
  await open();
  await ev("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  check("sheet-closes-on-escape", await ev("document.querySelector('#sheet').hidden"), "hidden");

  // 8. Target line: distinct from neighbours and from every token colour; its text still meets AA.
  await open();
  await tap("#go-def");
  const tgt =
    await ev(`(() => { const t = document.querySelector('#L${set.target}'); const n = document.querySelector('#L${set.target + 1}');
    const tokColours = new Set([...document.querySelectorAll('#code [class*=t-]')].map((e) => getComputedStyle(e).color));
    const bg = getComputedStyle(t).backgroundColor; const sym = getComputedStyle(document.querySelector('#code .tok')).backgroundColor;
    const spans = [...t.querySelectorAll('.src span')];
    return { target: t.classList.contains('target'), bg, nextBg: getComputedStyle(n).backgroundColor, sym, bgIsAColour: tokColours.has(bg),
      bar: getComputedStyle(t.querySelector('.no')).boxShadow !== 'none', low: [...spans, t.querySelector('.no')].map((e) => window.__ratio(e)).filter((r) => !(r >= 4.5)).length }; })()`);
  check(
    "target-line-distinct-and-readable",
    tgt.target && tgt.bg !== tgt.nextBg && tgt.bg !== tgt.sym && !tgt.bgIsAColour && tgt.bar && tgt.low === 0,
    JSON.stringify(tgt),
  );
  // Back after toggling wrap still returns to the tapped symbol, in the layout it was left in.
  await tap("#wrap");
  await tap("#back");
  const back =
    await ev(`(() => { const t = document.querySelector('#L${set.line} .tok.sel'); const r = t?.getBoundingClientRect();
    return { found: !!t, inView: !!r && r.top >= 0 && r.bottom <= innerHeight, wrap: document.querySelector('#code').classList.contains('wrap') }; })()`);
  check(
    "back-after-wrap-toggle-restores-symbol-and-layout",
    back.found && back.inView && back.wrap,
    JSON.stringify(back),
  );
}

// CIB-260 build footer + source-offset integrity + navigation, per data set x viewport (375, 390, 430) x colour scheme.
const VER_VIEWPORTS = [
  [375, 812],
  [390, 844],
  [430, 932],
];

/** What the build wrote (index.html) and what the checkout is at (git), read independently of the page. */
function expectedBuild() {
  const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  const stamp = /<meta name="refwing-build" content="([^"]*)">/.exec(html)?.[1] ?? null;
  const head = execFileSync("git", ["-C", repoRoot, "rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim();
  const m = /^([0-9a-f]{12})(\+dirty)?$/.exec(stamp ?? "");
  const footer = `Reader build ${m ? `${m[1]}${m[2] ? " +dirty" : ""}` : "unknown"} · mitt ${REV.slice(0, 12)} · tomli ${PY_REV.slice(0, 12)}`;
  return { stamp, head, revision: m?.[1] ?? null, footer };
}

async function verScenario(d, base, results, set, [w, h], scheme) {
  const P = `ver-${set.id}-${w}-${scheme}-`;
  const check = (id, ok, detail) => results.push({ id: P + id, ok: Boolean(ok), detail: String(detail) });
  const { ev, until, tap, text } = helpers(d);
  const want = expectedBuild();
  const data = JSON.parse(
    fs.readFileSync(path.join(dist, set.id === "tomli" ? "data-tomli.json" : "data.json"), "utf8"),
  );
  await d.viewport(w, h);
  await d.scheme(scheme);
  await d.goto(`${base}/${set.query}`);
  check("load", await until("document.body?.dataset.ready === '1'"), "ready");
  await ev(RATIO_JS);

  // 1. The footer: exactly the stamp the build wrote, and that stamp is the checkout's HEAD.
  const f = await ev(
    `(() => { const e = document.querySelector('#build'); return e ? { text: e.textContent, kids: e.children.length } : null; })()`,
  );
  check("footer-equals-build-stamp", f?.text === want.footer, `${f?.text} | stamp ${want.stamp}`);
  check("footer-is-text-only", f?.kids === 0, `children ${f?.kids}`);
  check(
    "footer-revision-equals-git-HEAD-short12",
    want.revision !== null && want.revision === want.head,
    `footer ${want.revision} HEAD ${want.head}${want.stamp?.endsWith("+dirty") ? " (dirty stamp)" : ""}`,
  );

  // 2. Visible at the bottom of the page without overlapping the code, wrapping allowed, no sideways page scroll.
  await ev("window.scrollTo(0, document.documentElement.scrollHeight)");
  await sleep(150);
  const geo =
    await ev(`(() => { const r = (e) => e.getBoundingClientRect(); const f = r(document.querySelector('#build'));
    const lines = document.querySelectorAll('#lines .ln'); const last = r(lines[lines.length - 1]);
    return { top: f.top, bottom: f.bottom, h: f.height, codeBottom: r(document.querySelector('#code')).bottom, lastLineBottom: last.bottom,
      vh: innerHeight, clipped: document.querySelector('#build').scrollWidth > document.querySelector('#build').clientWidth,
      page: document.documentElement.scrollWidth - innerWidth, sheetHidden: document.querySelector('#sheet').hidden }; })()`);
  check(
    "footer-visible-below-code-no-overlap",
    geo.sheetHidden &&
      geo.h > 0 &&
      geo.top >= 0 &&
      geo.bottom <= geo.vh &&
      geo.top >= geo.codeBottom - 0.5 &&
      geo.top >= geo.lastLineBottom - 0.5 &&
      !geo.clipped &&
      geo.page <= 0,
    JSON.stringify(geo),
  );
  const ratio = await ev("window.__ratio(document.querySelector('#build'))");
  check("footer-contrast-AA", ratio >= 4.5, ratio.toFixed(2));

  // 3. With the sheet open the footer is not permanently hidden: scrolled to the bottom it sits above the sheet.
  await ev(`document.querySelector('#L${set.line}').scrollIntoView({ block: 'start' })`);
  await ev("window.scrollBy(0, -80)");
  await sleep(150);
  await tap(
    `.tok[data-line="${set.line}"][data-start="${await ev(`[...document.querySelectorAll('.tok[data-line="${set.line}"]')].find(t => t.textContent === ${JSON.stringify(set.name)}).dataset.start`)}"]`,
  );
  await ev("window.scrollTo(0, document.documentElement.scrollHeight)");
  await sleep(150);
  const open =
    await ev(`(() => { const f = document.querySelector('#build').getBoundingClientRect(); const s = document.querySelector('#sheet').getBoundingClientRect();
    return { sheetOpen: !document.querySelector('#sheet').hidden, footerTop: f.top, footerBottom: f.bottom, sheetTop: s.top }; })()`);
  check(
    "footer-above-open-sheet",
    open.sheetOpen && open.footerTop >= 0 && open.footerBottom <= open.sheetTop + 0.5,
    JSON.stringify(open),
  );
  await tap("#sheet-close");

  // 4. Rendered tokens are the real source at the recorded offsets: every .tok equals source[line][start,end), every line equals the source line.
  for (const file of Object.keys(data.files)) {
    const lines = data.files[file].split("\n");
    const r = await ev(`(() => { const lines = ${JSON.stringify(lines)}; const sel = document.querySelector('#file');
      sel.value = ${JSON.stringify(file)}; sel.dispatchEvent(new Event('change'));
      if (document.querySelector('#code').dataset.file !== ${JSON.stringify(file)}) return { error: 'file not shown' };
      const bad = []; let toks = 0;
      for (const t of document.querySelectorAll('#code .tok')) { toks++; const l = Number(t.dataset.line), s = Number(t.dataset.start), e = Number(t.dataset.end);
        const src = (lines[l - 1] ?? '').slice(s, e); if (!(e > s) || t.textContent !== src) bad.push(l + ':' + s + '-' + e + ' ' + JSON.stringify(t.textContent) + ' vs ' + JSON.stringify(src)); }
      const rows = [...document.querySelectorAll('#lines .ln')]; const badLines = rows.filter((row, i) => row.querySelector('.src').textContent !== lines[i]).length;
      return { toks, bad: bad.length, first: bad.slice(0, 2), rows: rows.length, want: lines.length, badLines }; })()`);
    check(
      `offsets-intact-${file}`,
      r.error === undefined && r.toks > 0 && r.bad === 0 && r.rows === r.want && r.badLines === 0,
      JSON.stringify(r),
    );
  }

  // 5. Navigation still works at this size: select a symbol, definition, usages, distant jump.
  await d.goto(`${base}/${set.query}`);
  await until("document.body?.dataset.ready === '1'");
  const view = async (line) => {
    await ev(`document.querySelector('#L${line}').scrollIntoView({ block: 'start' })`);
    await ev("window.scrollBy(0, -80)");
    await sleep(150);
  };
  const pick = async (line, name) => {
    await view(line);
    const start = await ev(
      `[...document.querySelectorAll('.tok[data-line="${line}"]')].find(t => t.textContent === ${JSON.stringify(name)}).dataset.start`,
    );
    await tap(`.tok[data-line="${line}"][data-start="${start}"]`);
  };
  const usageRows = () => ev("[...document.querySelectorAll('#usages .usage')].map(b => b.textContent.split('  ')[0])");
  const isTarget = (line) => ev(`document.querySelector('#L${line}')?.classList.contains('target') === true`);
  if (set.id === "mitt") {
    await pick(12, "Handler");
    check("nav-definition", (await text("#sheet-note")) === "Definition: src/index.ts:5", await text("#sheet-note"));
    await tap("#go-def");
    check("nav-go-to-definition", await isTarget(5), "L5 target");
    await tap("#back");
    check("nav-back-restores-token", await ev("!!document.querySelector('#L12 .tok.sel')"), "L12 token selected");
    await tap("#L12 .tok.sel");
    await tap("#show-usages");
    const rows = await usageRows();
    check(
      "nav-usages",
      (await text("#show-usages")) === "Usages (4)" &&
        JSON.stringify(rows) === JSON.stringify([12, 26, 31, 50].map((n) => `src/index.ts:${n}`)),
      JSON.stringify(rows),
    );
    await tap("#usages .usage:nth-child(4)");
    check("nav-usage-jump", await isTarget(50), "L50 target");
  } else {
    await pick(111, "create_list_rule");
    check(
      "nav-definition",
      (await text("#sheet-note")) === "Definition: src/tomli/_parser.py:302",
      await text("#sheet-note"),
    );
    await tap("#go-def");
    check("nav-go-to-definition", await isTarget(302), "L302 target");
    await tap("#back");
    check("nav-back-restores-token", await ev("!!document.querySelector('#L111 .tok.sel')"), "L111 token selected");
    await pick(111, "out");
    await tap("#show-usages");
    const rows = await usageRows();
    check(
      "nav-usages",
      (await text("#show-usages")) === "Usages (5, may be incomplete)" &&
        JSON.stringify(rows) === JSON.stringify([102, 109, 111, 113, 132].map((n) => `src/tomli/_parser.py:${n}`)),
      JSON.stringify(rows),
    );
    await tap("#usages .usage:nth-child(5)");
    check("nav-usage-jump", await isTarget(132), "L132 target");
    await tap("#back");
    await pick(16, "match_to_datetime");
    check(
      "nav-distant-definition-_parser.py:16->_re.py:52",
      (await text("#sheet-note")) === "Definition: src/tomli/_re.py:52",
      await text("#sheet-note"),
    );
    await tap("#go-def");
    check(
      "nav-distant-jump-lands-in-_re.py",
      (await ev("document.querySelector('#file').value === 'src/tomli/_re.py'")) && (await isTarget(52)),
      await ev("document.querySelector('#file').value"),
    );
    await tap("#back");
    check(
      "nav-distant-back",
      await ev(
        "document.querySelector('#file').value === 'src/tomli/_parser.py' && !!document.querySelector('#L16 .tok.sel')",
      ),
      await ev("document.querySelector('#file').value"),
    );
  }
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
    for (const set of UX_SETS)
      for (const vp of UX_VIEWPORTS)
        for (const scheme of ["light", "dark"])
          await uxScenario(d, `http://127.0.0.1:${good.address().port}`, results, set, vp, scheme);
    for (const set of UX_SETS)
      for (const vp of VER_VIEWPORTS)
        for (const scheme of ["light", "dark"])
          await verScenario(d, `http://127.0.0.1:${good.address().port}`, results, set, vp, scheme);
    await d.viewport(390, 844);
    await d.scheme("light");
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
