import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { harnessManifest, PRODUCTION_CSP, writeHarnessExtension } from "./harnessExtension.mjs";
import { judgeMode } from "./judge.mjs";
import { listeningPort, parseArgs } from "./run.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ORIGIN = "http://127.0.0.1:18551";
const built = { content_security_policy: { extension_pages: PRODUCTION_CSP } };

test("the harness manifest carries the built production CSP unchanged and no permission", () => {
  const m = harnessManifest(built, ORIGIN);
  assert.deepEqual(m.content_security_policy, { extension_pages: PRODUCTION_CSP });
  assert.deepEqual(m.permissions, []);
  assert.deepEqual(m.background, { scripts: ["background.js"] });
  assert.deepEqual(m.content_scripts[0].matches, ["http://127.0.0.1/*"]);
  assert.deepEqual(m.host_permissions, ["http://127.0.0.1/*"]);
});

test("negative control: a built manifest with another CSP is refused", () => {
  for (const csp of [undefined, { extension_pages: `${PRODUCTION_CSP}; worker-src 'self'` }, PRODUCTION_CSP])
    assert.throws(() => harnessManifest({ content_security_policy: csp }, ORIGIN), /not the production CSP/);
});

test("the production CSP literal equals the source of truth in the extension", () => {
  const src = fs.readFileSync(
    path.join(here, "..", "..", "apps", "extension", "src", "gates", "extensionPagesCsp.ts"),
    "utf8",
  );
  assert.ok(src.includes(JSON.stringify(PRODUCTION_CSP)) || src.includes(`"${PRODUCTION_CSP}"`), "CSP string drifted");
});

test("writeHarnessExtension copies the real host bundles and refuses a build without them", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-ff-"));
  try {
    const b = path.join(tmp, "built");
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(b, "manifest.json"), JSON.stringify(built));
    assert.throws(
      () => writeHarnessExtension({ builtDir: b, outDir: path.join(tmp, "x"), fixtureOrigin: ORIGIN }),
      /analyzerWorker\.js is missing/,
    );
    fs.writeFileSync(path.join(b, "analyzerWorker.js"), "a");
    fs.writeFileSync(path.join(b, "pyWorker.js"), "p");
    const out = path.join(tmp, "ext");
    const r = writeHarnessExtension({ builtDir: b, outDir: out, fixtureOrigin: ORIGIN });
    assert.deepEqual(r, { included: ["analyzerWorker.js", "pyWorker.js"], engineIncluded: false });
    assert.equal(fs.readFileSync(path.join(out, "analyzerWorker.js"), "utf8"), "a");
    for (const f of ["background.js", "content.js", "manifest.json"]) assert.ok(fs.existsSync(path.join(out, f)), f);
    assert.throws(() => writeHarnessExtension({ builtDir: b, outDir: out, fixtureOrigin: ORIGIN }), /already exists/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the harness event page keeps the product keep-alive policy: getPlatformInfo, 10 s, only inside a job", () => {
  const bg = fs.readFileSync(path.join(here, "extension", "background.js"), "utf8");
  assert.match(bg, /const KEEP_ALIVE_MS = 10_000;/);
  assert.match(bg, /browser\.runtime\.getPlatformInfo\(\)/);
  assert.match(bg, /if \(keepAlive\) \{\s*ping\(\);\s*timer = setInterval\(ping, KEEP_ALIVE_MS\);/);
  assert.equal(bg.match(/setInterval\(/g)?.length, 1);
  assert.equal(bg.match(/new Worker\(/g)?.length, 1);
});

const complete = { type: "result", status: "complete", shards: 2 };
const goodMode = (over = {}) => ({
  engineIncluded: false,
  probe: {
    ts: complete,
    tsWarm: complete,
    python: { type: "result", status: "unavailable" },
    violations: [],
    workerErrors: [],
  },
  jobs: {
    keepAlive: {
      ms: 65_000,
      status: {
        bootId: "b1",
        record: {
          state: "done",
          startedBoot: "b1",
          doneBoot: "b1",
          analyses: 40,
          counts: { "result:complete": 40 },
          elapsedMs: 65_400,
        },
      },
    },
    noKeepAlive: { ms: 65_000, status: { bootId: "b2", record: { state: "running", startedBoot: "b1" } } },
  },
  ...over,
});
const result = (v, name) => v.checks.find((c) => c.name === name)?.result;

test("judge: a good run passes, and python without an engine is NOT_RUN, never PASS", () => {
  const v = judgeMode(goodMode());
  assert.equal(v.pass, true);
  assert.equal(result(v, "python-nested-worker"), "NOT_RUN");
  assert.equal(result(v, "job-with-keep-alive-survives"), "PASS");
  assert.equal(result(v, "control-without-keep-alive-is-unloaded"), "PASS");
});

test("judge negative controls: an unloaded keep-alive job, a surviving control, a CSP violation, a failed analysis", () => {
  const unloaded = goodMode();
  unloaded.jobs.keepAlive.status = { bootId: "b9", record: { state: "running", startedBoot: "b1" } };
  assert.equal(result(judgeMode(unloaded), "job-with-keep-alive-survives"), "FAIL");
  const short = goodMode();
  short.jobs.keepAlive.status.record.elapsedMs = 10_000;
  assert.equal(result(judgeMode(short), "job-with-keep-alive-survives"), "FAIL");
  const partial = goodMode();
  partial.jobs.keepAlive.status.record.counts = { "result:complete": 39, "timeout:": 1 };
  assert.equal(judgeMode(partial).pass, false);
  const controlSurvived = goodMode();
  controlSurvived.jobs.noKeepAlive.status = goodMode().jobs.keepAlive.status;
  assert.equal(result(judgeMode(controlSurvived), "control-without-keep-alive-is-unloaded"), "FAIL");
  const csp = goodMode();
  csp.probe.violations = [{ directive: "worker-src" }];
  assert.equal(judgeMode(csp).pass, false);
  const failed = goodMode();
  failed.probe.ts = { type: "timeout" };
  assert.equal(result(judgeMode(failed), "ts-analysis-in-worker"), "FAIL");
  const withEngine = goodMode({ engineIncluded: true });
  assert.equal(result(judgeMode(withEngine), "python-nested-worker"), "FAIL");
  // An engine that loads but indexes nothing (every file skipped) is not a Python result.
  const skippedAll = goodMode({ engineIncluded: true });
  skippedAll.probe.python = { type: "result", status: "partial", coverage: { indexed: 0, skipped: 1 } };
  assert.equal(result(judgeMode(skippedAll), "python-nested-worker"), "FAIL");
  skippedAll.probe.python = { type: "result", status: "complete", coverage: { indexed: 1, skipped: 0 } };
  assert.equal(result(judgeMode(skippedAll), "python-nested-worker"), "PASS");
});

test("judge: nothing run is not a pass", () => {
  const v = judgeMode({});
  assert.equal(v.pass, false);
  assert.ok(v.checks.every((c) => c.result === "NOT_RUN"));
});

test("parseArgs requires every path and refuses unknown modes", () => {
  const base = ["--firefox", "f", "--geckodriver", "g", "--built", "b", "--scratch", "s", "--out", "o"];
  assert.deepEqual(parseArgs(base).modes, ["default", "emptied"]);
  assert.equal(parseArgs([...base, "--job-ms", "70000"]).jobMs, 70_000);
  assert.throws(() => parseArgs(base.slice(2)), /--firefox is required/);
  assert.throws(() => parseArgs([...base, "--modes", "default,weird"]), /unknown mode/);
  assert.throws(() => parseArgs([...base, "--job-ms", "5"]), /--job-ms/);
});

test("listeningPort reads geckodriver's own ephemeral port and nothing else", () => {
  assert.equal(listeningPort("1796719768606\tgeckodriver\tINFO\tListening on 127.0.0.1:50078\n"), 50078);
  assert.equal(listeningPort("Listening on 127.0.0.1:0"), null);
  assert.equal(listeningPort("Listening on 127.0.0.1:70000"), null);
  assert.equal(listeningPort("Listening on 10.0.0.1:4444"), null);
  assert.equal(listeningPort("starting"), null);
});

test("run.mjs has no fixed port: the fixture binds 0 and geckodriver gets --port 0", () => {
  const src = fs.readFileSync(path.join(here, "run.mjs"), "utf8");
  assert.match(src, /fixture\.listen\(0, "127\.0\.0\.1"/);
  assert.match(src, /\["--port", "0", "--profile-root", profileRoot\]/);
  assert.doesNotMatch(src, /\b18551\b|\b18554\b/);
});
