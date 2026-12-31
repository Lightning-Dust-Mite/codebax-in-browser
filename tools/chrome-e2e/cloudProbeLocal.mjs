// LOCAL-ONLY probe (CIB-228, test-only, never shipped, never run by hosted CI; not wired into run.mjs or any workflow).
// What does the REAL built extension's REAL service worker observe when it calls a Cloud server on loopback?
//   node tools/chrome-e2e/cloudProbeLocal.mjs id                       print the deterministic extension id and exit
//   node tools/chrome-e2e/cloudProbeLocal.mjs run <BASE_URL> [A|B]     BASE_URL = http://127.0.0.1:<port>
// Mode A: the copy's manifest gets the CSP connect-src token only. Mode B: the token AND host_permissions http://127.0.0.1/*.
// The repo build is never modified: apps/extension/.output/chrome-mv3 is COPIED to a temp dir and only the copy is patched.
// env: CHROME_BIN (required for run), EXT_SRC (default apps/extension/.output/chrome-mv3), CHROME_NO_SANDBOX=1, CHROME_HEADLESS=1,
//      CBX_PROBE_STATE_DIR (where the public key is kept; default ~/.cache/cbx-cloud-probe).
// Prints one JSON summary and exits 0 whenever the probe ran: it reports observations, the caller judges.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp } from "./cdp.mjs";
import { childRunning, PROFILE_PREFIX, removeOwnProfile } from "./chromeGuard.mjs";
import {
  assertLoopbackOrigin,
  extensionIdFromSpki,
  loadOrCreatePublicKey,
  manifestDiff,
  patchCopy,
  probeExpression,
} from "./cloudProbeLocalLib.mjs";
import { cleanupTracked, installSignalHandlers, launchGuarded, readDebugWsUrl } from "./recoveryKillLib.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const here = path.dirname(fileURLToPath(import.meta.url));
const stateDir = process.env.CBX_PROBE_STATE_DIR || undefined;
const keyB64 = loadOrCreatePublicKey({ stateDir });
const extensionId = extensionIdFromSpki(Buffer.from(keyB64, "base64"));

const [cmd, baseArg, modeArg = "A"] = process.argv.slice(2);
if (cmd === "id") {
  console.log(extensionId);
  process.exit(0);
}
if (cmd !== "run" || baseArg === undefined) {
  console.error("usage: cloudProbeLocal.mjs id | run <http://127.0.0.1:PORT> [A|B]");
  process.exit(2);
}
const origin = assertLoopbackOrigin(baseArg.replace(/\/+$/, ""));
const mode = modeArg;
const CHROME_BIN = process.env.CHROME_BIN;
if (!CHROME_BIN) throw new Error("missing env CHROME_BIN");
const SRC = path.resolve(
  process.env.EXT_SRC || path.join(here, "..", "..", "apps", "extension", ".output", "chrome-mv3"),
);

const children = new Set();
const profiles = new Set();
const cleanupAll = () => cleanupTracked({ children, profiles, rm: (p) => removeOwnProfile(p) });
installSignalHandlers({ proc: process, cleanup: cleanupAll });
process.on("exit", cleanupAll);

const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-cloud-probe-ext-"));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE_PREFIX));
profiles.add(profile);
const { original, patched } = patchCopy({ srcDir: SRC, dstDir: copyDir, origin, mode, keyB64 });

let chromeProduct = null;
let summary;
try {
  const { chrome, cdp, product } = await launchGuarded({
    spawnChrome: () =>
      spawn(
        CHROME_BIN,
        [
          `--user-data-dir=${profile}`,
          "--remote-debugging-port=0",
          "--remote-allow-origins=*",
          `--load-extension=${copyDir}`,
          "--disable-features=DisableLoadExtensionCommandLineSwitch",
          "--no-proxy-server",
          "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-background-networking",
          "--disable-component-update",
          "--disable-sync",
          "--disable-default-apps",
          "--disable-gpu",
          "--disable-dev-shm-usage",
          "--window-size=1280,800",
          ...(process.env.CHROME_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
          ...(process.env.CHROME_HEADLESS === "1" ? ["--headless=new"] : []),
          "about:blank",
        ],
        { stdio: "ignore" },
      ),
    readWsUrl: () =>
      readDebugWsUrl({ read: () => fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8"), sleep }),
    connect: (url) => Cdp.connect(url),
    children,
  });
  chromeProduct = product;
  let sw = null;
  for (let i = 0; i < 80 && sw === null; i++) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    sw =
      targetInfos.find(
        (t) => t.type === "service_worker" && t.url === `chrome-extension://${extensionId}/background.js`,
      ) ?? null;
    if (sw === null) await sleep(250);
  }
  if (sw === null) throw new Error(`no service worker target for ${extensionId}: the extension did not load`);
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: sw.targetId, flatten: true });
  const r = await cdp.send(
    "Runtime.evaluate",
    { expression: probeExpression(origin), awaitPromise: true, returnByValue: true },
    sessionId,
    90_000,
  );
  if (r.exceptionDetails) throw new Error(`service worker eval: ${String(r.exceptionDetails.text).slice(0, 200)}`);
  summary = {
    mode,
    extensionId,
    base: origin,
    chrome: chromeProduct,
    observedOriginSeenByServer: r.result.value.origin,
    manifestChangedKeys: Object.keys(manifestDiff(original, patched)),
    results: r.result.value.results,
  };
  try {
    await cdp.send("Browser.close", {}, undefined, 10_000);
  } catch {
    // the socket may close before the reply
  }
  cdp.close();
  for (let i = 0; i < 100 && childRunning(chrome); i++) await sleep(100);
} finally {
  cleanupAll();
  fs.rmSync(copyDir, { recursive: true, force: true });
}
console.log(JSON.stringify(summary, null, 2));
process.exit(0);
