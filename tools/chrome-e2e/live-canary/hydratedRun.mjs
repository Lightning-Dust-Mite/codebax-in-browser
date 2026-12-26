// Host-run hydrated-DOM canary (CIB-220 CB02-T04). Usage: node tools/chrome-e2e/live-canary/hydratedRun.mjs --chrome <bin> --port <9500-9599>
// Env: HYDRATED_CANARY_OUT (JSON report path, written for EVERY outcome). One real Chrome, a throw-away profile, no extension, anonymous, read-only:
// two GETs of public github.com file pages (one commit URL, one branch URL). Exit codes: 0 ok; 1 mismatch; 2 NOT_VERIFIED (a page could not be read).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Cdp } from "../cdp.mjs";
import { SELECTORS } from "./adapterCanary.mjs";
import { runHydratedCanary } from "./hydratedCanary.mjs";

const arg = (k) => {
  const i = process.argv.indexOf(`--${k}`);
  return i < 0 ? null : process.argv[i + 1];
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chromeBin = arg("chrome");
const port = Number(arg("port"));
if (!chromeBin || !(port >= 9500 && port <= 9599)) {
  console.error("usage: --chrome <bin> --port <9500-9599>");
  process.exit(64);
}

// Runs in the page. Returns plain data only.
const SNAPSHOT = `(() => {
  const q = (s) => Array.from(document.querySelectorAll(s));
  return {
    regions: q(".${SELECTORS.region}").length,
    cursorAreas: q("#${SELECTORS.cursorArea}").length,
    rows: q(".${SELECTORS.row}").map((r) => ({ id: r.getAttribute("id"), line: r.getAttribute("${SELECTORS.lineNumberAttr}") })),
    embedded: q('${SELECTORS.embeddedScript}').map((s) => s.textContent),
  };
})()`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-hydrated-canary-"));
const chrome = spawn(
  chromeBin,
  [
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${profile}`,
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1200,900",
    "about:blank",
  ],
  { stdio: "ignore" },
);
let spawnError = null;
chrome.on("error", (e) => {
  spawnError = e; // e.g. ENOENT for a bad --chrome: reported as NOT_VERIFIED below, never an uncaught exit 1 (= MISMATCH)
});
let exited = false;
chrome.on("exit", () => {
  exited = true;
});
let cdp = null;
let result = { exitCode: 2, report: { schema: 1, outcome: "NOT_VERIFIED", results: [], why: "browser did not start" } };
try {
  let version = null;
  for (let i = 0; i < 60 && version === null && spawnError === null; i++) {
    await sleep(500);
    version = await fetch(`http://127.0.0.1:${port}/json/version`).then(
      (r) => r.json(),
      () => null,
    );
  }
  if (spawnError !== null) result.report.why = `chrome could not start: ${spawnError.code ?? "error"}`;
  if (version !== null) {
    cdp = await Cdp.connect(version.webSocketDebuggerUrl);
    const { targetInfos } = await cdp.send("Target.getTargets");
    const page = targetInfos.find((t) => t.type === "page");
    const { sessionId: s } = await cdp.send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    const P = (m, p = {}) => cdp.send(m, p, s);
    let status = null;
    cdp.onEvent = (msg) => {
      if (msg.sessionId === s && msg.method === "Network.responseReceived" && msg.params.type === "Document")
        status = msg.params.response.status;
    };
    await P("Page.enable");
    await P("Network.enable");
    const driver = {
      async snapshot(url) {
        status = null;
        const nav = await P("Page.navigate", { url });
        if (nav.errorText) return { kind: "unreachable", why: nav.errorText };
        if (status !== null && status !== 200) return { kind: "status", status };
        // Wait (bounded) for the hydrated code region and cursor area; a page that never gets them is judged as it stands.
        for (let i = 0; i < 40; i++) {
          await sleep(500);
          const r = await P("Runtime.evaluate", { expression: SNAPSHOT, returnByValue: true });
          const v = r.result?.value;
          if (v && v.regions >= 1 && v.cursorAreas >= 1) return { kind: "ok", snapshot: v };
        }
        const r = await P("Runtime.evaluate", { expression: SNAPSHOT, returnByValue: true });
        return r.result?.value ? { kind: "ok", snapshot: r.result.value } : { kind: "unreachable", why: "no snapshot" };
      },
    };
    result = await runHydratedCanary({ driver });
    result.report.browser = version.Browser;
  }
} catch (e) {
  result.report.why = String(e?.message ?? e).slice(0, 200);
} finally {
  cdp?.close();
  chrome.kill("SIGTERM");
  for (let i = 0; i < 10 && !exited && spawnError === null; i++) await sleep(300);
  if (!exited && spawnError === null) chrome.kill("SIGKILL");
  await sleep(300);
  fs.rmSync(profile, { recursive: true, force: true });
}
if (process.env.HYDRATED_CANARY_OUT)
  fs.writeFileSync(process.env.HYDRATED_CANARY_OUT, `${JSON.stringify(result.report, null, 2)}\n`);
console.log(JSON.stringify(result.report, null, 2));
process.exit(result.exitCode);
