// CIB-152: the REAL built Firefox product background (background.js, analyzerWorker.js, unmodified) indexing a small local fixture
// repository in a real Firefox, with a deliberately slow snapshot download. Node >= 22, no dependencies.
//
//   node tools/firefox-e2e/productRun.mjs --firefox <bin> --geckodriver <bin> --built apps/extension/.output/firefox-mv3 \
//     --scratch <empty dir> --out <result.json> [--drip-ms 65000] [--page-control]
//     [--files N] [--idle-timeout-ms M --after-ms W]
//
// How the product is reached with no live github.com: Firefox prefs map github.com, api.github.com and codeload.github.com to 127.0.0.1
// (`network.dns.localDomains`) and port 443 to one local HTTPS server (`network.socket.forcePort`); geckodriver's acceptInsecureCerts
// accepts that server's throwaway self-signed certificate. Nothing leaves the machine. The product's own code does the work: its
// background sees an `index` message (sent by probe.js, a content script added to a COPY of the product, see productFixture.mjs),
// resolves the commit through api.github.com, downloads the tarball from codeload.github.com (served one chunk per interval, so the
// download lasts --drip-ms), extracts it, runs its analyzer Worker and keeps the job record in memory. While the download runs the driver
// sends no message to the extension. The result is read once, after the window: `indexStatus` answers `job` with phase `complete`
// when the same event page lived through the whole run, and `unknown` when it was restarted (the registry is in memory).
// `--page-control` additionally fetches the same kind of slow body from a normal web page (no extension), for the unexplained ~60 s cut.
// `--files N` builds a synthetic N-module fixture (default 2). `--idle-timeout-ms M` sets Firefox's own pref
// `extensions.background.idle.timeout` (a browser setting; the product is unmodified) so the event page can idle-suspend sooner than the
// default; with `--after-ms W` the run then also waits W ms after the job, reads `indexStatus` (`unknown` = the page was unloaded and
// restarted with an empty registry), re-sends `index` (recovery, served by a fast 2 s download) and reads the new job.
// Labels: DESKTOP_REAL = real Firefox on a real desktop. A run here is evidence, not an acceptance, and not a support claim.
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import {
  buildFixtureTarball,
  dripChunks,
  FIXTURE_FILE,
  FIXTURE_HOSTS,
  FIXTURE_OWNER,
  FIXTURE_REPO,
  FIXTURE_REPO_ID,
  FIXTURE_SHA,
  makeSelfSigned,
  writeProductWithProbe,
} from "./productFixture.mjs";
import { startGecko, wdAt } from "./run.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

export function parseProductArgs(argv) {
  const out = { dripMs: 65_000, pageControl: false, files: 2 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--page-control") {
      out.pageControl = true;
      continue;
    }
    const v = argv[++i];
    if (a === "--firefox") out.firefox = v;
    else if (a === "--geckodriver") out.geckodriver = v;
    else if (a === "--built") out.built = v;
    else if (a === "--scratch") out.scratch = v;
    else if (a === "--out") out.out = v;
    else if (a === "--drip-ms") out.dripMs = Number(v);
    else if (a === "--files") out.files = Number(v);
    else if (a === "--idle-timeout-ms") out.idleTimeoutMs = Number(v);
    else if (a === "--after-ms") out.afterMs = Number(v);
    else throw new Error(`unknown argument ${a}`);
  }
  for (const k of ["firefox", "geckodriver", "built", "scratch", "out"])
    if (typeof out[k] !== "string") throw new Error(`--${k} is required`);
  if (!Number.isInteger(out.dripMs) || out.dripMs < 1_000) throw new Error("--drip-ms must be an integer >= 1000");
  if (!Number.isInteger(out.files) || out.files < 2) throw new Error("--files must be an integer >= 2");
  if (out.idleTimeoutMs !== undefined && (!Number.isInteger(out.idleTimeoutMs) || out.idleTimeoutMs < 1_000))
    throw new Error("--idle-timeout-ms must be an integer >= 1000");
  if (out.afterMs !== undefined && (!Number.isInteger(out.afterMs) || out.afterMs < 0))
    throw new Error("--after-ms must be a non-negative integer");
  return out;
}

const PAGE =
  '<!doctype html><title>cib-152 fixture</title><div class="react-code-lines"><div id="LC1" class="react-file-line">x</div></div>';

/** The local HTTPS server standing in for the three GitHub hosts; `events` records what it served and what the client did. */
function startFixtureServer({ tls, tarball, dripMs, events, laterDripMs = dripMs }) {
  const t0 = Date.now();
  let served = 0;
  const rec = (ev) => events.push({ tMs: Date.now() - t0, ...ev });
  const server = https.createServer(tls, (req, res) => {
    const host = String(req.headers.host ?? "").split(":")[0];
    const p = new URL(req.url ?? "/", "https://x").pathname;
    const cors = { "access-control-allow-origin": "*" };
    const json = (obj) => {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", ...cors });
      res.end(JSON.stringify(obj));
    };
    if (host === "github.com" && p === `/${FIXTURE_OWNER}/${FIXTURE_REPO}/blob/${FIXTURE_SHA}/${FIXTURE_FILE}`) {
      res.writeHead(200, { "content-type": "text/html" });
      return void res.end(PAGE);
    }
    if (host === "api.github.com") {
      rec({ ev: "api", path: p });
      const id = `/repositories/${FIXTURE_REPO_ID}`;
      if (p === `/repos/${FIXTURE_OWNER}/${FIXTURE_REPO}`) return json({ id: FIXTURE_REPO_ID });
      if (p.startsWith(`${id}/git/matching-refs/`)) return json([]);
      if (p === `${id}/git/commits/${FIXTURE_SHA}`) return json({ sha: FIXTURE_SHA });
    }
    if (host === "codeload.github.com" && /^\/[^/]+\/[^/]+\/tar\.gz\//.test(p)) {
      const label = p === `/${FIXTURE_OWNER}/${FIXTURE_REPO}/tar.gz/${FIXTURE_SHA}` ? "tarball" : "tarball-control";
      rec({ ev: `${label}-request`, path: p });
      const thisDrip = label === "tarball" && served++ > 0 ? laterDripMs : dripMs;
      const chunks = dripChunks(tarball, Math.max(1, Math.round(thisDrip / 1000)));
      const interval = thisDrip / chunks.length;
      res.writeHead(200, { "content-type": "application/x-gzip", "content-length": tarball.length, ...cors });
      let sent = 0;
      let i = 0;
      let finished = false;
      const start = Date.now();
      res.on("close", () => {
        if (!finished)
          rec({ ev: `${label}-closed-early`, afterMs: Date.now() - start, bytesSent: sent, of: tarball.length });
      });
      const next = () => {
        if (res.destroyed) return;
        const c = chunks[i++];
        if (c === undefined) {
          finished = true;
          res.end();
          return rec({ ev: `${label}-served-to-end`, ms: Date.now() - start, bytes: sent });
        }
        sent += c.length;
        res.write(c);
        setTimeout(next, interval);
      };
      return next();
    }
    rec({ ev: "unmatched", host, path: p });
    res.writeHead(404, cors);
    res.end();
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port })),
  );
}

export function judgeProduct(r) {
  const has = (ev) => r.server.some((e) => e.ev === ev);
  const checks = [
    [
      "index request accepted by the product background",
      r.start?.reply?.ok === true && r.start.reply.status === "started",
    ],
    [
      "snapshot served to its end (no early close)",
      has("tarball-served-to-end") && !r.server.some((e) => e.ev === "tarball-closed-early" && e.bytesSent < e.of),
    ],
    [
      "job record present after the window (same event page; `unknown` would mean it restarted)",
      r.final?.reply?.status === "job",
    ],
    ["job reached phase complete", r.final?.reply?.phase === "complete"],
  ];
  if (r.files > 2)
    checks.push(["all synthetic modules indexed (indexed === files)", r.final?.reply?.indexed === r.files]);
  if (r.afterMs !== null && r.afterMs !== undefined) {
    checks.push(
      [
        "recovery: a second `index` is accepted",
        r.recoverStart?.reply?.ok === true && r.recoverStart.reply.status === "started",
      ],
      [
        "recovery: the second job reached phase complete",
        r.recoverFinal?.reply?.status === "job" && r.recoverFinal.reply.phase === "complete",
      ],
    );
  }
  const mapped = checks.map(([name, ok]) => ({ name, result: ok ? "PASS" : "FAIL" }));
  // Observation, not a verdict: `unknown` after the idle wait means the event page was unloaded and restarted (registry is in memory).
  const afterIdleStatus = r.afterIdle?.reply?.status ?? null;
  return { checks: mapped, pass: mapped.every((c) => c.result === "PASS"), afterIdleStatus };
}

async function main() {
  const opts = parseProductArgs(process.argv.slice(2));
  fs.mkdirSync(opts.scratch, { recursive: true });
  const tls = makeSelfSigned(opts.scratch);
  const tarball = buildFixtureTarball(path.join(opts.scratch, "fixture"), opts.files);
  const events = [];
  const fx = await startFixtureServer({ tls, tarball, dripMs: opts.dripMs, events, laterDripMs: 2_000 });
  const result = {
    ticket: "CIB-152",
    kind: "product-background-run",
    label: "DESKTOP_REAL",
    dripMs: opts.dripMs,
    files: opts.files,
    idleTimeoutMs: opts.idleTimeoutMs ?? null,
    afterMs: opts.afterMs ?? null,
    startedAt: new Date().toISOString(),
    tarballBytes: tarball.length,
    server: events,
  };
  let gecko;
  let sid;
  let firefoxPid;
  let geckoPort;
  try {
    const extDir = path.join(opts.scratch, "product-ext");
    result.productCopy = writeProductWithProbe({ builtDir: opts.built, outDir: extDir });
    const profileRoot = path.join(opts.scratch, "profiles");
    fs.mkdirSync(profileRoot, { recursive: true });
    const started = await startGecko(opts.geckodriver, profileRoot);
    gecko = started.child;
    geckoPort = started.port;
    const wd = (m, p, b) => wdAt(started.port, m, p, b);
    const session = await wd("POST", "/session", {
      capabilities: {
        alwaysMatch: {
          browserName: "firefox",
          acceptInsecureCerts: true,
          "moz:firefoxOptions": {
            binary: opts.firefox,
            args: ["-headless"],
            prefs: {
              "network.dns.localDomains": FIXTURE_HOSTS.join(","),
              "network.socket.forcePort": `443=${fx.port}`,
              "datareporting.policy.dataSubmissionEnabled": false,
              ...(opts.idleTimeoutMs === undefined ? {} : { "extensions.background.idle.timeout": opts.idleTimeoutMs }),
            },
          },
        },
      },
    });
    sid = session.sessionId;
    const c = session.capabilities;
    firefoxPid = c["moz:processID"];
    result.browser = {
      browserVersion: c.browserVersion,
      buildID: c["moz:buildID"],
      platformName: c.platformName,
      headless: c["moz:headless"],
      geckodriverVersion: c["moz:geckodriverVersion"],
    };
    log("session", JSON.stringify(result.browser));
    const S = `/session/${sid}`;
    result.addonId = await wd("POST", `${S}/moz/addon/install`, { path: path.resolve(extDir), temporary: true });
    await wd("POST", `${S}/timeouts`, { script: opts.dripMs + 60_000 });
    const href = `https://github.com/${FIXTURE_OWNER}/${FIXTURE_REPO}/blob/${FIXTURE_SHA}/${FIXTURE_FILE}`;
    await wd("POST", `${S}/url`, { url: href });
    const exec = (script, args = []) => wd("POST", `${S}/execute/sync`, { script, args });
    let ready = false;
    for (let i = 0; i < 40 && !ready; i++) {
      ready = (await exec("return document.documentElement.getAttribute('data-cbx-ff-ready')")) === "1";
      if (!ready) await sleep(250);
    }
    if (!ready) throw new Error("probe content script not injected on the fixture github.com page");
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
    const t0 = Date.now();
    result.start = await send({ kind: "index", href, observed: FIXTURE_SHA });
    log("start", JSON.stringify(result.start));
    // The window: no message to the extension. Wait for the server to finish the body, then a margin for extraction and indexing.
    while (
      Date.now() - t0 < opts.dripMs + 120_000 &&
      !events.some((e) => e.ev === "tarball-served-to-end" || e.ev === "tarball-closed-early")
    )
      await sleep(500);
    result.windowMs = Date.now() - t0;
    if (opts.idleTimeoutMs === undefined) {
      await sleep(15_000);
      result.windowMs = Date.now() - t0;
      if (result.start?.reply?.jobId)
        result.final = await send({ kind: "indexStatus", jobId: result.start.reply.jobId });
    } else if (result.start?.reply?.jobId) {
      // A short idle timeout would unload the page during the default 15 s margin once the job is done and the hold released, so the
      // first status read is taken right after the body ends and polled until the job settles (`unknown` stops the poll at once).
      const settleBy = Date.now() + 30_000;
      for (;;) {
        result.final = await send({ kind: "indexStatus", jobId: result.start.reply.jobId });
        const rep = result.final?.reply;
        if (rep?.status !== "job" || rep.phase === "complete" || rep.phase === "failed" || Date.now() > settleBy) break;
        await sleep(500);
      }
      result.windowMs = Date.now() - t0;
    }
    log("final", JSON.stringify(result.final));
    if (opts.afterMs !== undefined) {
      await sleep(opts.afterMs);
      result.afterIdle = await send({ kind: "indexStatus", jobId: result.start.reply.jobId });
      log("after idle", JSON.stringify(result.afterIdle));
      result.recoverStart = await send({ kind: "index", href, observed: FIXTURE_SHA });
      log("recover start", JSON.stringify(result.recoverStart));
      // The page may idle-suspend again once the job is done, so the status is polled promptly (each poll is a message that wakes it).
      const reStart = Date.now();
      while (Date.now() - reStart < 60_000 && result.recoverStart?.reply?.jobId) {
        result.recoverFinal = await send({ kind: "indexStatus", jobId: result.recoverStart.reply.jobId });
        const rep = result.recoverFinal?.reply;
        if (rep?.status === "job" && (rep.phase === "complete" || rep.phase === "failed")) break;
        await sleep(500);
      }
      log("recover final", JSON.stringify(result.recoverFinal));
    }
    if (opts.pageControl) {
      const url = `https://codeload.github.com/${FIXTURE_OWNER}/${FIXTURE_REPO}/tar.gz/${"1".repeat(40)}`;
      result.pageControl = await wd("POST", `${S}/execute/async`, {
        script: `const done = arguments[arguments.length - 1]; const t0 = Date.now(); let n = 0;
          fetch(arguments[0], { credentials: 'omit' }).then(async (r) => { const rd = r.body.getReader(); for (;;) { const { done: d, value } = await rd.read(); if (d) break; n += value.length; } done({ ok: true, bytes: n, ms: Date.now() - t0 }); }).catch((e) => done({ ok: false, error: String(e), bytes: n, ms: Date.now() - t0 }));`,
        args: [url],
      });
      log("page control", JSON.stringify(result.pageControl));
    }
  } catch (e) {
    result.error = String(e);
    log("ERROR", String(e));
  } finally {
    try {
      if (sid !== undefined && geckoPort !== undefined && gecko?.exitCode === null)
        await wdAt(geckoPort, "DELETE", `/session/${sid}`).catch(() => undefined);
    } finally {
      await sleep(500);
      if (Number.isInteger(firefoxPid)) {
        try {
          process.kill(firefoxPid, 0);
          process.kill(firefoxPid, "SIGTERM");
        } catch {
          // already gone
        }
      }
      if (gecko !== undefined && gecko.exitCode === null) gecko.kill("SIGTERM");
      fx.server.closeAllConnections?.();
      fx.server.close();
    }
  }
  result.verdict = judgeProduct(result);
  result.pass = result.verdict.pass && result.error === undefined;
  fs.writeFileSync(opts.out, `${JSON.stringify(result, null, 2)}\n`);
  for (const c of result.verdict.checks) console.log(`${c.result} ${c.name}`);
  console.log(`overall: ${result.pass ? "PASS" : "FAIL"} (${opts.out})`);
  process.exitCode = result.pass ? 0 : 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname))
  await main();
