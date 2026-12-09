// CIB-152 real-Firefox run of the Worker analyzer host (ADR-0008 sections 13 and 14). Node >= 22, no dependencies: a local fixture
// server, geckodriver (WebDriver classic, `moz/addon/install` as a temporary add-on) and a fresh throwaway profile per mode.
//
//   node tools/firefox-e2e/run.mjs --firefox <firefox binary> --geckodriver <geckodriver binary> \
//     --built apps/extension/.output/firefox-mv3 --scratch <empty scratch dir> --out <result.json> [--job-ms 65000] [--modes default,emptied]
//
// Modes: `default` leaves Firefox's base extension CSP at its default; `emptied` sets extensions.webextensions.base-content-security-policy
// to "" (as the first E1 runs did). Per mode: (1) the real built product extension is installed as a temporary add-on (install only);
// (2) the harness extension (harnessExtension.mjs: the real analyzerWorker.js and pyWorker.js) is installed, a probe runs TypeScript and
// Python requests through the real Worker, then two jobs of --job-ms each hold the Worker with real TypeScript analyses back to back, one
// with the product keep-alive policy and one without (control). During a job the driver sends NO message to the extension; it asks
// for the job record only after the window. Results are labelled DESKTOP_REAL with the exact browser version.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { writeHarnessExtension } from "./harnessExtension.mjs";
import { judgeMode } from "./judge.mjs";

// No fixed port: the fixture server binds port 0 and geckodriver is started with `--port 0`; its own "Listening on" line gives the
// port, so the harness can never address another process's server or driver.
const GECKO_LISTENING = /Listening on 127\.0\.0\.1:(\d{1,5})\b/;

/** The port geckodriver reports in its "Listening on 127.0.0.1:<port>" log line, or null. */
export function listeningPort(line) {
  const m = GECKO_LISTENING.exec(line);
  const port = m === null ? Number.NaN : Number(m[1]);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

export function parseArgs(argv) {
  const out = { jobMs: 65_000, modes: ["default", "emptied"] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === "--firefox") out.firefox = v;
    else if (a === "--geckodriver") out.geckodriver = v;
    else if (a === "--built") out.built = v;
    else if (a === "--scratch") out.scratch = v;
    else if (a === "--out") out.out = v;
    else if (a === "--job-ms") out.jobMs = Number(v);
    else if (a === "--modes") out.modes = String(v).split(",");
    else throw new Error(`unknown argument ${a}`);
    i++;
  }
  for (const k of ["firefox", "geckodriver", "built", "scratch", "out"])
    if (typeof out[k] !== "string") throw new Error(`--${k} is required`);
  if (!Number.isInteger(out.jobMs) || out.jobMs < 1_000) throw new Error("--job-ms must be an integer >= 1000");
  for (const m of out.modes) if (m !== "default" && m !== "emptied") throw new Error(`unknown mode ${m}`);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

/** Start geckodriver on an ephemeral port; resolves with the child and the port it reports, or rejects (killing the child). */
export function startGecko(bin, profileRoot) {
  const child = spawn(bin, ["--port", "0", "--profile-root", profileRoot], { stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    let buffered = "";
    const timer = setTimeout(() => fail(new Error("geckodriver did not report a listening port within 15 s")), 15_000);
    const fail = (e) => {
      clearTimeout(timer);
      child.kill("SIGTERM");
      reject(e);
    };
    const onData = (chunk) => {
      buffered += chunk.toString();
      const port = listeningPort(buffered);
      if (port === null) return;
      clearTimeout(timer);
      child.stdout.removeAllListeners("data");
      child.stderr.removeAllListeners("data");
      child.stdout.resume();
      child.stderr.resume();
      child.off("error", onError);
      child.off("exit", onExit);
      resolve({ child, port });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const onError = (e) => fail(e);
    const onExit = (code) => fail(new Error(`geckodriver exited early (${code})`));
    child.once("error", onError);
    child.once("exit", onExit);
  });
}

/** Is a process we started still alive? (signal 0 only tests; it sends nothing.) */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function wdAt(port, method, p, body) {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${p}: ${JSON.stringify(j)}`);
  return j.value;
}

async function runMode(opts, mode, fixturePort) {
  const result = { mode, baseCspEmptied: mode === "emptied", label: "DESKTOP_REAL" };
  const profileRoot = path.join(opts.scratch, `profiles-${mode}`);
  fs.mkdirSync(profileRoot, { recursive: true });
  let gecko;
  let geckoPort;
  let sid;
  let firefoxPid;
  try {
    const started = await startGecko(opts.geckodriver, profileRoot);
    gecko = started.child;
    geckoPort = started.port;
    const wd = (method, p, body) => wdAt(started.port, method, p, body);
    const session = await wd("POST", "/session", {
      capabilities: {
        alwaysMatch: {
          browserName: "firefox",
          "moz:firefoxOptions": {
            binary: opts.firefox,
            args: ["-headless"],
            prefs: {
              ...(mode === "emptied" ? { "extensions.webextensions.base-content-security-policy": "" } : {}),
              "datareporting.policy.dataSubmissionEnabled": false,
            },
          },
        },
      },
    });
    sid = session.sessionId;
    const c = session.capabilities;
    firefoxPid = c["moz:processID"];
    result.browser = {
      browserName: c.browserName,
      browserVersion: c.browserVersion,
      buildID: c["moz:buildID"],
      platformName: c.platformName,
      platformVersion: c.platformVersion,
      geckodriverVersion: c["moz:geckodriverVersion"],
      headless: c["moz:headless"],
    };
    log(mode, "session", JSON.stringify(result.browser));
    const S = `/session/${sid}`;
    try {
      result.productInstall = {
        addonId: await wd("POST", `${S}/moz/addon/install`, { path: path.resolve(opts.built), temporary: true }),
      };
    } catch (e) {
      result.productInstall = { error: String(e) };
    }
    const extDir = path.join(opts.scratch, `harness-ext-${mode}`);
    const written = writeHarnessExtension({
      builtDir: opts.built,
      outDir: extDir,
      fixtureOrigin: `http://127.0.0.1:${fixturePort}`,
    });
    result.included = written.included;
    result.engineIncluded = written.engineIncluded;
    result.harnessAddonId = await wd("POST", `${S}/moz/addon/install`, { path: extDir, temporary: true });
    await wd("POST", `${S}/url`, { url: `http://127.0.0.1:${fixturePort}/` });
    const exec = (script, args = []) => wd("POST", `${S}/execute/sync`, { script, args });
    let ready = false;
    for (let i = 0; i < 40 && !ready; i++) {
      ready = (await exec("return document.documentElement.getAttribute('data-cbx-ff-ready')")) === "1";
      if (!ready) await sleep(250);
    }
    if (!ready) throw new Error("harness content script not injected");
    let seq = 0;
    const send = async (msg, waitMs = 30_000) => {
      const id = `c${++seq}`;
      await exec("document.dispatchEvent(new CustomEvent('cbx-ff-cmd',{detail:arguments[0]}))", [
        JSON.stringify({ id, msg }),
      ]);
      const t0 = Date.now();
      while (Date.now() - t0 < waitMs) {
        const v = await exec("return document.documentElement.getAttribute('data-cbx-ff-'+arguments[0])", [id]);
        if (v) return JSON.parse(v);
        await sleep(250);
      }
      return { harnessTimeout: waitMs };
    };
    const probe = await send({ op: "probe" }, 180_000);
    result.probe = probe.reply?.probe ?? { error: probe.error ?? probe };
    log(mode, "probe", JSON.stringify(result.probe));
    result.jobs = {};
    for (const [name, keepAlive] of [
      ["keepAlive", true],
      ["noKeepAlive", false],
    ]) {
      const jobId = `${mode}-${name}-${Date.now()}`;
      const started = await send({ op: "job-start", jobId, ms: opts.jobMs, keepAlive });
      // No message to the extension during the job window: only the job's own keep-alive (if any) may keep the event page alive.
      await sleep(opts.jobMs + 15_000);
      const status = await send({ op: "job-status", jobId });
      result.jobs[name] = { ms: opts.jobMs, started: started.reply, status: status.reply ?? status };
      log(mode, name, JSON.stringify(result.jobs[name]));
    }
  } catch (e) {
    result.error = String(e);
    log(mode, "ERROR", String(e));
  } finally {
    // Only processes this run started: the session's Firefox (geckodriver's child) and geckodriver itself. Each step runs even when
    // the previous one failed, so a failed DELETE cannot orphan either.
    try {
      if (sid !== undefined && geckoPort !== undefined && gecko?.exitCode === null)
        await wdAt(geckoPort, "DELETE", `/session/${sid}`).catch(() => undefined);
    } finally {
      await sleep(500);
      if (Number.isInteger(firefoxPid) && alive(firefoxPid)) process.kill(firefoxPid, "SIGTERM");
      if (gecko !== undefined && gecko.exitCode === null) gecko.kill("SIGTERM");
      await sleep(500);
    }
  }
  result.verdict = judgeMode(result);
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.scratch, { recursive: true });
  const fixture = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end("<!doctype html><title>cib-152 firefox fixture</title><p>fixture</p>");
  });
  await new Promise((r) => fixture.listen(0, "127.0.0.1", r));
  const fixturePort = fixture.address().port;
  const results = { ticket: "CIB-152", jobMs: opts.jobMs, startedAt: new Date().toISOString(), modes: [] };
  try {
    for (const mode of opts.modes) results.modes.push(await runMode(opts, mode, fixturePort));
  } finally {
    fixture.close();
  }
  results.pass = results.modes.length > 0 && results.modes.every((m) => m.verdict.pass && m.error === undefined);
  fs.writeFileSync(opts.out, `${JSON.stringify(results, null, 2)}\n`);
  for (const m of results.modes) for (const c of m.verdict.checks) console.log(`${m.mode}: ${c.result} ${c.name}`);
  console.log(`overall: ${results.pass ? "PASS" : "FAIL"} (${opts.out})`);
  process.exitCode = results.pass ? 0 : 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname))
  await main();
