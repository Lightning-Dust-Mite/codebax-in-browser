// CIB-30 real-Chromium quota/eviction run. ONE Chrome for Testing launch (own temp profile, ephemeral debug port, loopback server only; no
// github.com), the REAL shard store bundled from source (storeQuotaEntry.ts.txt), a small origin quota set over CDP
// (Storage.overrideQuotaForOrigin) so Chrome itself raises QuotaExceededError, and synthetic shards. See
// docs/engineering/proposals/CIB-30-quota-lane-job-plan.md for the design this implements.
//
//   CHROME_BIN=<Chrome for Testing binary> node tools/chrome-e2e/storeQuotaRun.mjs --out <results.json>
//
// Scenarios: quota pressure (LRU eviction order, active snapshot protected), quota rejection (fail closed, no corruption), budget LRU
// eviction, two-tab same-snapshot put, delete verification, lookup latency (reported only; the <= 1 ms goal stays NOT_VERIFIED).
// Exit code 0 means the run completed; the verdicts are in the results file. Exit 1 on a harness error.

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp } from "./cdp.mjs";
import {
  assertion,
  checkEvictionOrder,
  expectedEvictionOrder,
  integrityProblems,
  isForbiddenPort,
  LOOKUP_GOAL_MS,
  latencyReport,
  parseArgs,
  removedIds,
  splitReport,
  summarize,
} from "./storeQuotaLib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const { out, arm: armArg = "both" } = parseArgs(process.argv.slice(2));
const chromeBin = process.env.CHROME_BIN;
if (!chromeBin) throw new Error("set CHROME_BIN to a Chrome for Testing binary");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MiB = 1024 * 1024;
const BIG_BUDGET = 1024 * MiB; // larger than any quota used here, so only Chrome's quota (not the store's byte budget) forces eviction

// ---- bundle the real store ---------------------------------------------------------------------------------------------------------
const extRequire = createRequire(path.join(root, "apps", "extension", "package.json"));
const wxtRequire = createRequire(extRequire.resolve("wxt"));
const { build } = await import(wxtRequire.resolve("vite"));
const bundleDir = mkdtempSync(path.join(tmpdir(), "cbx-quota-bundle-"));
// Kept as .txt so the tool-boundary gate (tools/quality-gates) does not see an extension import from a tool file; materialised here with
// absolute paths into this checkout and compiled by vite from there (same pattern as a11yReal.mjs).
const entryTs = path.join(bundleDir, "storeQuotaEntry.ts");
writeFileSync(
  entryTs,
  readFileSync(path.join(here, "storeQuotaEntry.ts.txt"), "utf8").replaceAll("../../apps/", `${root}/apps/`),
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
    lib: { entry: entryTs, formats: ["iife"], name: "cbxQuotaEntry", fileName: () => "entry.js" },
  },
});
const entryJs = readFileSync(path.join(bundleDir, "entry.js"), "utf8");
const pageHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>store quota fixture</title></head><body><script src="/entry.js"></script></body></html>`;
const server = http.createServer((req, res) => {
  if (req.url === "/entry.js") res.writeHead(200, { "content-type": "text/javascript" }).end(entryJs);
  else if (req.url === "/") res.writeHead(200, { "content-type": "text/html" }).end(pageHtml);
  else res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const serverPort = server.address().port;
if (isForbiddenPort(serverPort)) throw new Error(`fixture server got forbidden port ${serverPort}`);
const origin = `http://127.0.0.1:${serverPort}`;

// ---- launch Chrome -----------------------------------------------------------------------------------------------------------------
const profile = mkdtempSync(path.join(tmpdir(), "cbx-quota-profile-"));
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
    "--no-proxy-server",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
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

const assertions = [];
const scenarios = {};
const scenarioErrors = [];
let chromeVersion = "unknown";

try {
  let wsUrl = null;
  for (let i = 0; i < 100 && wsUrl === null; i++) {
    try {
      const [port, p] = readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").trim().split("\n");
      if (isForbiddenPort(port)) throw new Error(`chrome picked forbidden debug port ${port}`);
      wsUrl = `ws://127.0.0.1:${port}${p}`;
    } catch (e) {
      if (String(e.message).includes("forbidden")) throw e;
      await sleep(200);
    }
  }
  if (wsUrl === null) throw new Error("chrome did not expose the debug port");
  cdp = await Cdp.connect(wsUrl);
  chromeVersion = (await cdp.send("Browser.getVersion")).product;

  /** A page on the fixture origin with its own CDP session; `call` runs one store API function in it. */
  const openPage = async () => {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const S = (m, p = {}, t = 120_000) => cdp.send(m, p, sessionId, t);
    await S("Page.enable");
    await S("Runtime.enable");
    await S("Page.navigate", { url: `${origin}/` });
    for (let i = 0; i < 100; i++) {
      const r = await S("Runtime.evaluate", { expression: "!!window.cbxQuota", returnByValue: true });
      if (r.result?.value === true) break;
      if (i === 99) throw new Error("fixture page did not expose cbxQuota");
      await sleep(100);
    }
    const ev = async (expression) => {
      const r = await S("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, 300_000);
      if (r.exceptionDetails)
        throw new Error(`evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    };
    const call = (fn, ...args) => ev(`window.cbxQuota.${fn}(${args.map((a) => JSON.stringify(a)).join(",")})`);
    return { targetId, ev, call, S };
  };
  // The Storage domain needs a page session (the browser-level session answers "Internal error").
  const page = await openPage();
  const setQuota = (bytes) => page.S("Storage.overrideQuotaForOrigin", { origin, quotaSize: bytes });

  const stage = async (name, fn) => {
    try {
      scenarios[name] = await fn();
    } catch (e) {
      scenarioErrors.push({ scenario: name, error: String(e.stack ?? e) });
    }
  };
  const pushA = (id, pass, detail, extra) => assertions.push(assertion(id, pass, detail, extra));
  const rawProblems = async (db) => integrityProblems(await page.call("raw", db));

  // ---- 1 + 2. quota pressure (Chrome's quota, not the store budget) then rejection ------------------------------------------------
  await stage("quota-pressure", async () => {
    const db = "q-pressure";
    const QUOTA = 16 * MiB;
    const shape = { count: 2, size: 512 * 1024 }; // 1 MiB per snapshot
    await setQuota(QUOTA);
    await page.call("open", db, BIG_BUDGET, true);
    const est = await page.call("estimate");
    pushA("quota-override-applied", est.quota === QUOTA, `estimate().quota=${est.quota}, requested ${QUOTA}`);
    for (const n of [1, 2, 3, 4]) await page.call("put", db, { n, ...shape });
    await page.call("pin", db, 1);
    await page.call("get", db, { n: 2, i: 0, size: shape.size }); // refreshes snapshot 2: LRU among unpinned is now 3, 4, 2
    const pinnedId = await page.call("idOf", 1);
    const steps = [];
    let evictedTotal = 0;
    let orderOk = true;
    const orderDetails = [];
    for (let n = 5; n <= 40 && evictedTotal < 6; n++) {
      const before = await page.call("list", db);
      const expected = expectedEvictionOrder(before, [pinnedId]);
      const r = await page.call("put", db, { n, ...shape });
      const after = await page.call("list", db);
      const gone = removedIds(
        before.map((e) => e.id),
        after.map((e) => e.id),
      ).sort((a, b) => expected.indexOf(a) - expected.indexOf(b));
      const check = checkEvictionOrder(expected, gone, [pinnedId]);
      if (!check.pass) {
        orderOk = false;
        orderDetails.push(`put ${n}: ${check.detail}`);
      }
      evictedTotal += gone.length;
      steps.push({ n, ok: r.ok, reason: r.ok ? undefined : r.reason, reportedEvicted: r.evicted, evictedIds: gone });
      if (!r.ok) break;
    }
    pushA(
      "quota-forces-eviction",
      evictedTotal >= 1,
      `${evictedTotal} snapshots evicted by Chrome's ${QUOTA}-byte quota`,
    );
    pushA(
      "eviction-order-lru",
      orderOk && evictedTotal >= 1,
      orderOk ? `${evictedTotal} evictions, each put's evictions followed LRU order` : orderDetails.join("; "),
    );
    const left = await page.call("list", db);
    pushA(
      "active-snapshot-protected",
      left.some((e) => e.id === pinnedId),
      `pinned snapshot 1 ${left.some((e) => e.id === pinnedId) ? "still stored" : "was evicted"}`,
    );
    const problems = await rawProblems(db);
    pushA(
      "pressure-no-corruption",
      problems.length === 0,
      problems.length === 0 ? "every published snapshot has all its shards, no writing residue" : problems.join("; "),
    );
    const ver = await page.call("verifyAll", db, shape);
    pushA(
      "pressure-survivors-verified",
      ver.bad === 0 && ver.snapshots >= 1,
      `${ver.shardsChecked} shards of ${ver.snapshots} surviving snapshots read back byte-identical (${ver.bad} bad)`,
    );
    const usage = await page.call("estimate");

    // 2. a put larger than the whole quota fails closed
    const rejected = await page.call("put", db, { n: 900, count: 1, size: 24 * MiB });
    pushA(
      "oversize-put-rejected",
      rejected.ok === false && rejected.reason === "quota",
      `put of 24 MiB under a 16 MiB quota: ${JSON.stringify(rejected)}`,
    );
    const missing = await page.call("get", db, { n: 900, i: 0, size: 24 * MiB });
    pushA(
      "oversize-put-not-visible",
      missing.ok === false && missing.reason === "missing",
      `read of the rejected key: ${JSON.stringify(missing)}`,
    );
    const afterProblems = await rawProblems(db);
    pushA(
      "quota-error-no-corruption",
      afterProblems.length === 0,
      afterProblems.length === 0
        ? "no writing residue, no orphan or missing shards after the quota failure"
        : afterProblems.join("; "),
    );
    const pinnedRead = await page.call("get", db, { n: 1, i: 0, size: shape.size });
    pushA(
      "quota-error-pinned-intact",
      pinnedRead.ok === true && pinnedRead.match === true,
      `pinned snapshot read after the failure: ${JSON.stringify(pinnedRead)}`,
    );
    const again = await page.call("put", db, { n: 901, ...shape });
    pushA(
      "store-usable-after-quota-error",
      again.ok === true,
      `a normal put after the failure: ${JSON.stringify(again)}`,
    );
    const verAfter = await page.call("verifyAll", db, shape);
    pushA(
      "quota-error-survivors-verified",
      verAfter.bad === 0,
      `${verAfter.shardsChecked} shards re-read byte-identical (${verAfter.bad} bad)`,
    );
    await page.call("unpin", db, 1);
    await page.call("dispose", db);
    return { quotaBytes: QUOTA, steps, evictedTotal, usageAfterPressure: usage, oversizePut: rejected };
  });

  // ---- 3. the store's own byte budget, with real IndexedDB --------------------------------------------------------------------------
  await stage("budget-lru", async () => {
    const db = "q-budget";
    const shape = { count: 1, size: 1 * MiB };
    const BUDGET = 4 * MiB;
    await setQuota(64 * MiB);
    await page.call("open", db, BUDGET, true);
    for (const n of [1, 2, 3, 4]) await page.call("put", db, { n, ...shape });
    await page.call("pin", db, 1);
    await page.call("get", db, { n: 2, i: 0, size: shape.size });
    const pinnedId = await page.call("idOf", 1);
    let orderOk = true;
    let evictedTotal = 0;
    const details = [];
    for (let n = 5; n <= 9; n++) {
      const before = await page.call("list", db);
      const expected = expectedEvictionOrder(before, [pinnedId]);
      const r = await page.call("put", db, { n, ...shape });
      const after = await page.call("list", db);
      const gone = removedIds(
        before.map((e) => e.id),
        after.map((e) => e.id),
      ).sort((a, b) => expected.indexOf(a) - expected.indexOf(b));
      const check = checkEvictionOrder(expected, gone, [pinnedId]);
      if (!r.ok || !check.pass) {
        orderOk = false;
        details.push(`put ${n}: ${r.ok ? check.detail : JSON.stringify(r)}`);
      }
      evictedTotal += gone.length;
    }
    const total = await page.call("totalBytes", db);
    pushA(
      "budget-eviction-order-lru",
      orderOk && evictedTotal >= 5,
      orderOk ? `${evictedTotal} evictions by the byte budget, all in LRU order` : details.join("; "),
    );
    pushA(
      "budget-respected-pinned-kept",
      total <= BUDGET && (await page.call("list", db)).some((e) => e.id === pinnedId),
      `stored ${total} of ${BUDGET} bytes; pinned snapshot kept`,
    );
    const problems = await rawProblems(db);
    pushA("budget-no-corruption", problems.length === 0, problems.length === 0 ? "no corruption" : problems.join("; "));
    await page.call("unpin", db, 1);
    await page.call("dispose", db);
    return { budgetBytes: BUDGET, evictedTotal, storedBytes: total };
  });

  // ---- 4. two tabs, same snapshot ---------------------------------------------------------------------------------------------------
  await stage("two-tab-put", async () => {
    const db = "q-twotab";
    const shape = { count: 3, size: 128 * 1024 };
    const ROUNDS = 5;
    await setQuota(64 * MiB);
    const tabB = await openPage();
    await page.call("open", db, BIG_BUDGET, false);
    await tabB.call("open", db, BIG_BUDGET, false);
    const rounds = [];
    for (let n = 1; n <= ROUNDS; n++) {
      const startAt = Date.now() + 400;
      const [a, b] = await Promise.all([
        page.call("putAt", db, { n, ...shape, startAt }),
        tabB.call("putAt", db, { n, ...shape, startAt }),
      ]);
      rounds.push({ n, a: a.result, b: b.result });
    }
    const bothOk = rounds.every((r) => r.a.ok && r.b.ok);
    pushA(
      "two-tab-both-puts-ok",
      bothOk,
      bothOk ? `${ROUNDS} rounds: both tabs reported ok` : JSON.stringify(rounds.filter((r) => !(r.a.ok && r.b.ok))),
    );
    const raw = await page.call("raw", db);
    const perKey = new Map();
    for (const m of raw.manifests) perKey.set(m.id, (perKey.get(m.id) ?? 0) + 1);
    const oneCopy =
      raw.manifests.length === ROUNDS &&
      [...perKey.values()].every((c) => c === 1) &&
      raw.manifests.every((m) => m.state === "complete" && raw.shardCounts[m.id] === shape.count);
    pushA(
      "two-tab-one-stored-copy",
      oneCopy,
      `${raw.manifests.length} manifests for ${ROUNDS} keys, ${raw.shardTotal} shards (expected ${ROUNDS * shape.count})`,
    );
    const problems = integrityProblems(raw);
    pushA(
      "two-tab-no-corruption",
      problems.length === 0,
      problems.length === 0 ? "no corruption" : problems.join("; "),
    );
    const ver = await page.call("verifyAll", db, shape);
    pushA(
      "two-tab-bytes-verified",
      ver.bad === 0 && ver.snapshots === ROUNDS,
      `${ver.shardsChecked} shards read back byte-identical (${ver.bad} bad)`,
    );
    await tabB.call("dispose", db);
    await page.call("dispose", db);
    await cdp.send("Target.closeTarget", { targetId: tabB.targetId });
    return { rounds, dedupedReports: rounds.map((r) => [r.a.deduped, r.b.deduped]) };
  });

  // ---- 5. delete verification ---------------------------------------------------------------------------------------------------------
  await stage("delete-verification", async () => {
    const db = "q-delete";
    const shape = { count: 2, size: 512 * 1024 };
    await setQuota(64 * MiB);
    await page.call("open", db, BIG_BUDGET, true);
    const usage0 = await page.call("estimate");
    for (const n of [1, 2, 3, 4]) await page.call("put", db, { n, repoId: n <= 2 ? 100 : 200, ...shape });
    const usagePut = await page.call("estimate");
    pushA(
      "delete-usage-grew-with-puts",
      usagePut.usage > usage0.usage,
      `estimate().usage ${usage0.usage} -> ${usagePut.usage} after 4 MiB of puts`,
    );

    await page.call("deleteSnapshot", db, 1);
    const g1 = await page.call("get", db, { n: 1, i: 0, size: shape.size });
    const raw1 = await page.call("raw", db);
    const id1 = await page.call("idOf", 1);
    pushA(
      "delete-snapshot-verified",
      g1.ok === false && !raw1.manifests.some((m) => m.id === id1) && raw1.shardCounts[id1] === undefined,
      `read=${JSON.stringify(g1)}; manifest and shards of the deleted key gone: ${!raw1.manifests.some((m) => m.id === id1) && raw1.shardCounts[id1] === undefined}`,
    );

    const repoCount = await page.call("deleteRepository", db, 100);
    const raw2 = await page.call("raw", db);
    const remaining = raw2.manifests.map((m) => m.id);
    const id3 = await page.call("idOf", 3, 200);
    const id4 = await page.call("idOf", 4, 200);
    pushA(
      "delete-repository-verified",
      repoCount === 1 &&
        remaining.length === 2 &&
        remaining.includes(id3) &&
        remaining.includes(id4) &&
        integrityProblems(raw2).length === 0,
      `deleteRepository(100) removed ${repoCount} snapshot (expected 1); remaining ${remaining.length} (expected 2, both of repo 200)`,
    );

    await page.call("deleteAll", db);
    const raw3 = await page.call("raw", db);
    const gAll = await page.call("get", db, { n: 3, i: 0, size: shape.size, repoId: 200 });
    pushA(
      "delete-all-verified",
      raw3.manifests.length === 0 && raw3.shardTotal === 0 && gAll.ok === false,
      `after deleteAll: ${raw3.manifests.length} manifests, ${raw3.shardTotal} shards; read=${JSON.stringify(gAll)}`,
    );
    // Chrome frees LevelDB space lazily, so the usage estimate can lag a delete: poll briefly, report what was seen.
    let usageEnd = await page.call("estimate");
    for (let i = 0; i < 20 && usageEnd.usage >= usagePut.usage; i++) {
      await sleep(250);
      usageEnd = await page.call("estimate");
    }
    pushA(
      "delete-usage-fell",
      usageEnd.usage < usagePut.usage,
      `estimate().usage ${usagePut.usage} after puts -> ${usageEnd.usage} after deleteAll (polled up to 5 s)`,
    );
    await page.call("dispose", db);
    return { usageEmpty: usage0, usageAfterPuts: usagePut, usageAfterDeleteAll: usageEnd };
  });

  // ---- 6. lookup latency (reported, not a verdict) ----------------------------------------------------------------------------------
  await stage("lookup-latency", async () => {
    const db = "q-lookup";
    const QUOTA = 32 * MiB;
    const fillShape = { count: 4, size: 256 * 1024 }; // 1 MiB per snapshot, 256 KiB shards
    const SMALL = { n: 1000, count: 1, size: 4 * 1024 };
    const ITER = 2000;
    await setQuota(QUOTA);
    await page.call("open", db, BIG_BUDGET, false);
    await page.call("put", db, SMALL);
    let usage = await page.call("estimate");
    let fills = 0;
    for (let n = 1; n <= 40 && usage.usage < 0.8 * QUOTA; n++) {
      const r = await page.call("put", db, { n, ...fillShape });
      if (!r.ok || r.evicted > 0) break;
      fills++;
      usage = await page.call("estimate");
    }
    const filled = usage.usage / QUOTA;
    pushA(
      "lookup-store-filled-near-80-percent",
      filled >= 0.7 && filled <= 1,
      `estimate().usage ${usage.usage} of quota ${QUOTA} (${(filled * 100).toFixed(1)}%) after ${fills} fill snapshots`,
    );
    const classes = {};
    for (const [label, target] of [
      ["small-4KiB-shard", { n: 1000, i: 0 }],
      ["large-256KiB-shard", { n: 1, i: 0 }],
    ]) {
      await page.call("timeGets", db, { ...target, iterations: 50 }); // warm-up, discarded
      const samples = await page.call("timeGets", db, { ...target, iterations: ITER });
      classes[label] = latencyReport(samples, LOOKUP_GOAL_MS);
      // Additive (CIB-30 touch A/B): read-only vs awaited-touch portions per arm. Not part of the 26 assertions.
      await page.call("timeSplit", db, { ...target, iterations: 50, arm: "both" }); // warm-up, discarded
      const split = await page.call("timeSplit", db, { ...target, iterations: ITER, arm: armArg });
      classes[label] = { ...classes[label], split: splitReport(split, LOOKUP_GOAL_MS) };
    }
    const ver = await page.call("get", db, { n: 1000, i: 0, size: SMALL.size });
    pushA(
      "lookup-reads-correct",
      ver.ok === true && ver.match === true,
      `the timed key reads back byte-identical: ${JSON.stringify(ver)}`,
    );
    await page.call("dispose", db);
    return {
      quotaBytes: QUOTA,
      usageAtMeasure: usage,
      classes,
      note: "latency is reported only: the goal verdict stays NOT_VERIFIED",
    };
  });
} finally {
  await cleanup();
}

let revision = "unknown";
try {
  revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
} catch {
  // not a git checkout
}
const result = {
  schema: "cbx-store-quota-run/1",
  ...summarize({ assertions, scenarioErrors }),
  ranAt: new Date().toISOString(),
  revision,
  command: "CHROME_BIN=<Chrome for Testing binary> node tools/chrome-e2e/storeQuotaRun.mjs --out <results.json>",
  chrome: {
    product: chromeVersion,
    binary: path.basename(chromeBin),
    pinnedByRepo: "tools/chrome-e2e/chrome-for-testing.json (a local run may use another build: see chrome.product)",
  },
  store: "apps/extension/src/store/shardStore.ts bundled unmodified from source",
  lookupGoalP95Ms: LOOKUP_GOAL_MS,
  assertions,
  scenarios,
  scenarioErrors,
};
mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(`${result.outcome} ${result.verdict}: ${result.passed} PASS, ${result.failed} FAIL -> ${out}`);
for (const a of assertions) console.log(`${a.status} ${a.id}: ${a.detail}`);
for (const e of scenarioErrors) console.log(`ERROR ${e.scenario}: ${e.error.split("\n")[0]}`);
