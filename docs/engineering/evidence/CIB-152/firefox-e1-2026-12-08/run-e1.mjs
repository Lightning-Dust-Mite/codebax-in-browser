// E1 harness. Usage: node run-e1.mjs <firefox-binary> <geckodriver-binary> <out.json>
// Starts a local http fixture (127.0.0.1), geckodriver, a fresh throwaway profile (geckodriver default), installs ./extension as a
// temporary add-on over WebDriver (moz/addon/install) and runs the E1 checks. Node >= 22, no dependencies.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const [firefoxBin, geckoBin, outFile] = process.argv.slice(2);
const FIXTURE_PORT = 18541;
const GECKO_PORT = 18544;
const JOB_MS = Number(process.env.E1_JOB_MS ?? 35000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

const fixture = http.createServer((_req, res) => {
  res.setHeader("content-type", "text/html");
  res.end("<!doctype html><title>e1 fixture</title><p>fixture</p>");
});
await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));

const profile = path.join(process.env.E1_SCRATCH ?? ".", "ff-profile-e1");
mkdirSync(profile, { recursive: true });
const gecko = spawn(geckoBin, ["--port", String(GECKO_PORT), "--profile-root", profile], { stdio: ["ignore", "inherit", "inherit"] });
await sleep(1500);

const base = `http://127.0.0.1:${GECKO_PORT}`;
async function wd(method, p, body) {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${p}: ${JSON.stringify(j)}`);
  return j.value;
}
const results = { label: "DESKTOP_REAL", checks: {}, notRun: [] };
let sid;
try {
  const session = await wd("POST", "/session", {
    capabilities: {
      alwaysMatch: {
        browserName: "firefox",
        "moz:firefoxOptions": {
          binary: firefoxBin,
          args: ["-headless"],
          prefs: { "extensions.webextensions.base-content-security-policy": "", "datareporting.policy.dataSubmissionEnabled": false },
        },
      },
    },
  });
  sid = session.sessionId;
  results.browser = {
    browserName: session.capabilities.browserName,
    browserVersion: session.capabilities.browserVersion,
    platformName: session.capabilities.platformName,
    platformVersion: session.capabilities.platformVersion,
    buildID: session.capabilities["moz:buildID"],
    geckodriverVersion: session.capabilities["moz:geckodriverVersion"],
    headless: session.capabilities["moz:headless"],
    processID: session.capabilities["moz:processID"],
  };
  log("session", JSON.stringify(results.browser));
  const S = `/session/${sid}`;
  const addonId = await wd("POST", `${S}/moz/addon/install`, { path: path.join(here, "extension"), temporary: true });
  results.addonId = addonId;
  log("addon installed", addonId);
  await wd("POST", `${S}/url`, { url: `http://127.0.0.1:${FIXTURE_PORT}/` });
  const exec = (script, args = []) => wd("POST", `${S}/execute/sync`, { script, args });

  // Is the content script injected (host permission granted for a temporary MV3 install)?
  let ready = false;
  for (let i = 0; i < 20 && !ready; i++) {
    ready = (await exec("return document.documentElement.getAttribute('data-e1-ready')")) === "1";
    if (!ready) await sleep(500);
  }
  results.contentScriptInjected = ready;
  log("content script injected:", ready);
  if (!ready) throw new Error("content script not injected");

  let seq = 0;
  async function cmd(op, msg, waitMs = 15000) {
    const id = `c${++seq}`;
    await exec(
      "document.dispatchEvent(new CustomEvent('e1-cmd',{detail:arguments[0]}))",
      [JSON.stringify({ id, op, msg })],
    );
    const t0 = Date.now();
    while (Date.now() - t0 < waitMs) {
      const v = await exec("return document.documentElement.getAttribute('data-e1-'+arguments[0])", [id]);
      if (v) return JSON.parse(v);
      await sleep(250);
    }
    return { harnessTimeout: true, waitedMs: waitMs };
  }
  const sendB = async (msg, waitMs) => (await cmd("send", msg, waitMs)).reply;

  // (f) + (e): sender fields and promise-ness
  results.checks.e_chromeSendMessagePromise = await cmd("send", { op: "boot" });
  results.checks.e_chromeSendMessageCallbackForm = await cmd("send-callback", { op: "boot" });
  results.checks.e_browserSendMessage = await cmd("send-browser", { op: "boot" });
  const s = await sendB({ op: "sender" });
  results.checks.f_sender = s;
  log("sender", JSON.stringify(s));

  // (g) dynamic import of the WAR without use_dynamic_url, and the bare-chrome send from inside the imported module
  results.checks.g_dynamicImportWar = await cmd("import", null);

  // (a) (c) (d) Worker under the exact production CSP, nested Worker, IndexedDB
  results.checks.abcd_worker = await sendB({ op: "worker-checks" }, 30000);
  log("worker-checks", JSON.stringify(results.checks.abcd_worker));

  // (b) keep-alive scenarios. Each records bootId before and after; a changed bootId means the event page was unloaded.
  async function bootNow() {
    const r = await sendB({ op: "boot" });
    return { bootId: r.bootId, loads: r.loads };
  }
  const scenarios = {};
  const KEEPALIVE_ONLY = process.env.E1_MODE === "keepalive";
  if (KEEPALIVE_ONLY) {
    // Follow-up: does anything keep the event page alive through a job of 2+ idle periods (JOB_MS, default 65 s here)?
    async function runKa(name, keepalive, pinger) {
      const jobId = `${name}-${Date.now()}`;
      if (pinger === "port") await cmd("port-open", null);
      if (pinger) await cmd("ping-start", { via: pinger });
      const started = await sendB({ op: "job-fire", ms: JOB_MS, jobId, keepalive });
      await sleep(JOB_MS + 10000);
      if (pinger) await cmd("ping-stop", null);
      if (pinger === "port") await cmd("port-close", null);
      const status = await sendB({ op: "job-status", jobId });
      scenarios[name] = { jobMs: JOB_MS, startedBoot: started.bootId, status: status.record, bootAfter: status.bootId, survived: status.record?.state === "done" };
      log(name, JSON.stringify(scenarios[name]));
    }
    await runKa("ka_none", undefined, undefined);
    await runKa("ka_api_timer", "api-timer", undefined);
    await runKa("ka_worker_heartbeat_only", "heartbeat", undefined);
    await runKa("ka_worker_heartbeat_plus_api", "heartbeat-api", undefined);
    await runKa("ka_content_sendmessage_ping", undefined, "send");
    await runKa("ka_content_port_ping", undefined, "port");
    results.checks.b_keepAliveFollowUp = { jobMs: JOB_MS, scenarios };
    throw new Error("keepalive-mode-complete");
  }

  // S2 control: idle, nothing running. Shows whether this Firefox unloads the event page inside the window at all.
  {
    const before = await bootNow();
    const t0 = Date.now();
    await sleep(JOB_MS + 10000);
    const after = await bootNow();
    scenarios.s2_control_idle = { before, after, waitedMs: Date.now() - t0, unloaded: before.bootId !== after.bootId };
    log("s2", JSON.stringify(scenarios.s2_control_idle));
  }
  // S1: Worker job in the event page, nothing else keeping it alive (fire and forget)
  {
    const jobId = `s1-${Date.now()}`;
    const started = await sendB({ op: "job-fire", ms: JOB_MS, jobId });
    const t0 = Date.now();
    await sleep(JOB_MS + 10000);
    const status = await sendB({ op: "job-status", jobId });
    scenarios.s1_worker_job_only = { startedBoot: started.bootId, status: status.record, bootAfter: status.bootId, waitedMs: Date.now() - t0 };
    log("s1", JSON.stringify(scenarios.s1_worker_job_only));
  }
  // S3: pending sendMessage reply held for the whole job (the caller awaits the reply)
  {
    const t0 = Date.now();
    const r = await cmd("send", { op: "job-await", ms: JOB_MS }, JOB_MS + 30000);
    scenarios.s3_pending_reply = { elapsedMs: Date.now() - t0, reply: r.reply ?? r };
    log("s3", JSON.stringify(scenarios.s3_pending_reply));
  }
  // S4: open runtime port from the content script held open for the window, no worker (MDN: ports cannot prevent unloading)
  {
    const before = await bootNow();
    await cmd("port-open", null);
    const t0 = Date.now();
    await sleep(JOB_MS + 10000);
    const portEcho = await exec("return document.documentElement.getAttribute('data-e1-c' + arguments[0] + '-msg')", [seq]);
    const after = await bootNow();
    await cmd("port-close", null);
    scenarios.s4_open_port_idle = { before, after, waitedMs: Date.now() - t0, unloaded: before.bootId !== after.bootId, portEcho };
    log("s4", JSON.stringify(scenarios.s4_open_port_idle));
  }
  // S5: open port AND worker job together
  {
    await cmd("port-open", null);
    const jobId = `s5-${Date.now()}`;
    const started = await sendB({ op: "job-fire", ms: JOB_MS, jobId });
    await sleep(JOB_MS + 10000);
    const status = await sendB({ op: "job-status", jobId });
    await cmd("port-close", null);
    scenarios.s5_port_plus_worker = { startedBoot: started.bootId, status: status.record, bootAfter: status.bootId };
    log("s5", JSON.stringify(scenarios.s5_port_plus_worker));
  }
  results.checks.b_keepAlive = { jobMs: JOB_MS, scenarios };
} catch (e) {
  if (String(e) !== "Error: keepalive-mode-complete") {
    results.error = String(e);
    log("ERROR", String(e));
  }
} finally {
  writeFileSync(outFile, `${JSON.stringify(results, null, 2)}\n`);
  try {
    if (sid) await wd("DELETE", `/session/${sid}`);
  } catch {}
  gecko.kill("SIGTERM");
  fixture.close();
}
