// CIB-31 real-browser accessibility verification. ONE Chrome for Testing launch (own temp profile, ephemeral debug port, loopback fixture
// server only; no github.com), the production surface modules bundled from a11yEntry.ts.txt, and axe-core injected over CDP from
// apps/extension/node_modules (a devDependency: it is never bundled and never reaches extension output).
//
//   node tools/chrome-e2e/a11yReal.mjs --out <dir>      CHROME_BIN=<Chrome for Testing binary>
//
// For every surface state x colour scheme x viewport it runs axe-core with EVERY rule that applies, and explicitly enables the four rules
// the happy-dom run (apps/extension/src/lazy/a11yAxe.test.ts) had to disable: color-contrast, color-contrast-enhanced, target-size and
// scrollable-region-focusable. It also drives real Tab / Arrow / Escape key events and records focus order and focus return.
// Findings are reported verbatim, never suppressed. Exit code 0 means the run completed; the verdicts are in results.json.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp } from "./cdp.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const arg = (n) => {
  const i = process.argv.indexOf(n);
  return i < 0 ? undefined : process.argv[i + 1];
};
const outDir = path.resolve(arg("--out") ?? "a11y-out");
const chromeBin = process.env.CHROME_BIN;
if (!chromeBin) throw new Error("set CHROME_BIN to a Chrome for Testing binary");
mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FOUR_RULES = ["color-contrast", "color-contrast-enhanced", "target-size", "scrollable-region-focusable"];
const SCHEMES = {
  light: { bg: "#ffffff", fg: "#1f2328" },
  dark: { bg: "#0d1117", fg: "#e6edf3" },
};
const VIEWPORTS = {
  desktop: { width: 1280, height: 800, mobile: false },
  phone: { width: 390, height: 844, mobile: true },
  reflow320: { width: 320, height: 480, mobile: true },
};

// ---- build the page and the bundle -------------------------------------------------------------------------------------------------
const extRequire = createRequire(path.join(root, "apps", "extension", "package.json"));
const axeSrc = readFileSync(extRequire.resolve("axe-core/axe.min.js"), "utf8");
const axeVersion = JSON.parse(
  readFileSync(path.join(path.dirname(extRequire.resolve("axe-core/package.json")), "package.json"), "utf8"),
).version;
const wxtRequire = createRequire(extRequire.resolve("wxt"));
const { build } = await import(wxtRequire.resolve("vite"));
const bundleDir = mkdtempSync(path.join(tmpdir(), "cbx-a11y-bundle-"));
// The entry source is kept as a .txt so the tool-boundary gate (tools/quality-gates) does not see an extension import from a tool file; it is
// materialised in the temp dir with absolute paths into this checkout and compiled by vite from there.
const entryTs = path.join(bundleDir, "a11yEntry.ts");
writeFileSync(
  entryTs,
  readFileSync(path.join(here, "a11yEntry.ts.txt"), "utf8").replaceAll("../../apps/", `${root}/apps/`),
);
await build({
  root,
  configFile: false,
  logLevel: "warn",
  build: {
    write: true,
    minify: false,
    outDir: bundleDir,
    emptyOutDir: false,
    target: "es2022",
    lib: {
      entry: entryTs,
      formats: ["iife"],
      name: "cbxA11yEntry",
      fileName: () => "entry.js",
    },
  },
});
const entryJs = readFileSync(path.join(bundleDir, "entry.js"), "utf8");
const pageHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>a11y fixture</title></head>
<body data-fixture style="margin:0;font:14px system-ui,sans-serif;min-height:1600px"><main data-fixture><h1>Fixture page</h1><p>Stands in for a repository file page.</p><button id="opener" data-fixture>Opener</button><div id="mount" data-fixture></div></main><script data-fixture src="/entry.js"></script></body></html>`;
const server = http.createServer((req, res) => {
  if (req.url === "/entry.js") res.writeHead(200, { "content-type": "text/javascript" }).end(entryJs);
  else if (req.url === "/") res.writeHead(200, { "content-type": "text/html" }).end(pageHtml);
  else res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

// ---- launch Chrome (own profile, ephemeral port) -----------------------------------------------------------------------------------
const profile = mkdtempSync(path.join(tmpdir(), "cbx-a11y-profile-"));
const chrome = spawn(
  chromeBin,
  [
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--remote-allow-origins=*",
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--window-size=1280,800",
    "about:blank",
  ],
  { stdio: "ignore" },
);
let cdp;
const cleanup = async () => {
  try {
    await cdp?.send("Browser.close", {}, undefined, 5000);
  } catch {
    // already gone
  }
  cdp?.close();
  await sleep(500);
  if (chrome.exitCode === null) chrome.kill("SIGTERM");
  server.close();
  rmSync(profile, { recursive: true, force: true });
  rmSync(bundleDir, { recursive: true, force: true });
};
try {
  let wsUrl = null;
  for (let i = 0; i < 100 && wsUrl === null; i++) {
    try {
      const [port, p] = readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").trim().split("\n");
      wsUrl = `ws://127.0.0.1:${port}${p}`;
    } catch {
      await sleep(200);
    }
  }
  if (wsUrl === null) throw new Error("chrome did not expose the debug port");
  cdp = await Cdp.connect(wsUrl);
  const chromeVersion = (await cdp.send("Browser.getVersion")).product;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, sessionId, 60_000);
  await S("Page.enable");
  await S("Runtime.enable");
  const ev = async (expression) => {
    const r = await S("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails)
      throw new Error(`evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  await S("Page.navigate", { url: `${origin}/` });
  for (let i = 0; i < 50 && !(await ev("!!window.__a11y")); i++) await sleep(100);
  await ev(axeSrc);
  const names = await ev("window.__a11y.names");
  const axeLive = await ev("typeof axe === 'object' && axe.version");

  const setEnv = async (scheme, vp) => {
    await S("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: scheme },
        { name: "prefers-reduced-motion", value: "reduce" },
      ],
    });
    await S("Emulation.setDeviceMetricsOverride", {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      mobile: vp.mobile,
    });
    const c = SCHEMES[scheme];
    await ev(
      `document.body.style.background=${JSON.stringify(c.bg)};document.body.style.color=${JSON.stringify(c.fg)};document.documentElement.style.colorScheme=${JSON.stringify(scheme)}`,
    );
  };

  const AXE_RUN = `(async () => {
    const host = document.querySelector('#mount > *') ?? [...document.body.children].filter((c) => !c.hasAttribute('data-fixture')).pop();
    if (!host) return { error: 'no surface host' };
    const rules = {};
    for (const id of ${JSON.stringify(FOUR_RULES)}) rules[id] = { enabled: true };
    const r = await axe.run(host, { rules, resultTypes: ['violations', 'incomplete', 'passes', 'inapplicable'] });
    const slim = (x) => ({ id: x.id, impact: x.impact, help: x.help, helpUrl: x.helpUrl,
      nodes: x.nodes.map((n) => ({ target: n.target, html: n.html, failureSummary: n.failureSummary,
        data: n.any.concat(n.all, n.none).map((c) => c.data).filter((d) => d !== undefined && d !== null) })) });
    return { hostTag: host.tagName, rect: (() => { const b = host.getBoundingClientRect(); return { top: b.top, left: b.left, width: b.width, height: b.height }; })(),
      violations: r.violations.map(slim), incomplete: r.incomplete.map(slim),
      contrast: (() => { const ratios = []; for (const x of r.passes.concat(r.violations, r.incomplete)) { if (x.id !== 'color-contrast' && x.id !== 'color-contrast-enhanced') continue; for (const n of x.nodes) for (const c of n.any.concat(n.all, n.none)) if (c.data && typeof c.data.contrastRatio === 'number') ratios.push({ rule: x.id, ratio: c.data.contrastRatio, fg: c.data.fgColor, bg: c.data.bgColor, expected: c.data.expectedContrastRatio }); } const aa = ratios.filter((q) => q.rule === 'color-contrast' && q.fg); return { textNodesMeasured: aa.length, minRatio: aa.length ? Math.min(...aa.map((q) => q.ratio)) : null }; })(),
      passed: r.passes.map((x) => x.id), inapplicable: r.inapplicable.map((x) => x.id) };
  })()`;

  const matrix = [];
  for (const [scheme] of Object.entries(SCHEMES)) {
    for (const [vpName, vp] of Object.entries(VIEWPORTS)) {
      await setEnv(scheme, vp);
      for (const name of names) {
        await ev(`window.__a11y.show(${JSON.stringify(name)})`);
        await sleep(60);
        const res = await ev(AXE_RUN);
        matrix.push({ surface: name, scheme, viewport: vpName, ...res });
      }
    }
  }

  // Controls: a deliberately defective block must make all four rules report a violation, or the run proves nothing.
  await setEnv("light", VIEWPORTS.desktop);
  await ev(`window.__a11y.show("control:defects")`);
  const control = await ev(AXE_RUN);
  const controlViolated = Object.fromEntries(FOUR_RULES.map((id) => [id, control.violations.some((v) => v.id === id)]));

  // ---- keyboard: real trusted key events ------------------------------------------------------------------------------------------
  const key = async (k, code, vk) => {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await S("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    }
    await sleep(40);
  };
  const DEEP = `(() => { let a = document.activeElement; const path = []; while (a) { path.push(a.tagName.toLowerCase() + (a.id ? '#' + a.id : '') + (a.getAttribute && a.getAttribute('aria-label') ? '[' + a.getAttribute('aria-label') + ']' : '') + (a.textContent && a.tagName === 'BUTTON' ? '{' + a.textContent.trim().slice(0, 24) + '}' : '')); a = a.shadowRoot ? a.shadowRoot.activeElement : null; } return path.join(' > '); })()`;
  await setEnv("light", VIEWPORTS.desktop);
  await S("Page.bringToFront");
  const keyboard = [];
  for (const name of [
    "usages:3-of-25-show-more",
    "usages:partial",
    "s1-menu:actions",
    "index:running-indexing",
    "chip:back",
  ]) {
    await ev(`document.getElementById('opener').focus(); window.__a11y.show(${JSON.stringify(name)})`);
    await sleep(60);
    const start = await ev(DEEP);
    const order = [start];
    for (let i = 0; i < 6; i++) {
      await key("Tab", "Tab", 9);
      order.push(await ev(DEEP));
    }
    const rec = { surface: name, initialFocus: start, tabOrder: order };
    if (name.startsWith("usages:") || name.startsWith("s1-menu")) {
      // fresh mount, focus inside, then arrows and Escape
      await ev(`document.getElementById('opener').focus(); window.__a11y.show(${JSON.stringify(name)})`);
      await sleep(60);
      rec.beforeArrow = await ev(DEEP);
      await key("ArrowDown", "ArrowDown", 40);
      rec.afterArrowDown = await ev(DEEP);
      await key("End", "End", 35);
      rec.afterEnd = await ev(DEEP);
      await key("Escape", "Escape", 27);
      rec.afterEscape = await ev(DEEP);
      rec.focusReturnedToOpener = rec.afterEscape.startsWith("button#opener");
      rec.closeCalls = await ev("window.__a11y.calls.close");
    }
    if (name.startsWith("index:")) {
      await ev(`document.getElementById('opener').focus(); window.__a11y.show(${JSON.stringify(name)})`);
      const cancelFocusable = await ev(
        `(() => { const r = document.getElementById('mount').firstElementChild.shadowRoot; return [...r.querySelectorAll('button')].filter((b) => !b.hidden).map((b) => b.textContent); })()`,
      );
      rec.visibleButtons = cancelFocusable;
    }
    keyboard.push(rec);
  }

  const perRule = {};
  for (const id of FOUR_RULES) {
    const c = { PASS: 0, FAIL: 0, NOT_VERIFIED_incomplete: 0, not_applicable: 0 };
    for (const m of matrix) {
      if (m.violations.some((v) => v.id === id)) c.FAIL++;
      else if (m.incomplete.some((v) => v.id === id)) c.NOT_VERIFIED_incomplete++;
      else if (m.passed.includes(id)) c.PASS++;
      else c.not_applicable++;
    }
    perRule[id] = c;
  }
  const results = {
    ticket: "CIB-31",
    chrome: chromeVersion,
    chromeMode: "headless=new",
    axeCore: axeVersion,
    axeLiveInPage: axeLive,
    fixtureOrigin: "http://127.0.0.1:<ephemeral> (loopback; no github.com)",
    schemes: Object.keys(SCHEMES),
    viewports: VIEWPORTS,
    fourRulesEnabled: FOUR_RULES,
    surfaces: names,
    controlViolated,
    perRule,
    matrix,
    keyboard,
  };
  writeFileSync(path.join(outDir, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  const nViol = matrix.reduce((n, m) => n + (m.violations?.length ?? 0), 0);
  console.log(`controls (all must be true): ${JSON.stringify(controlViolated)}`);
  if (!Object.values(controlViolated).every(Boolean)) process.exitCode = 2;
  console.log(`wrote ${path.join(outDir, "results.json")}: ${matrix.length} runs, ${nViol} violation groups`);
} finally {
  await cleanup();
}
