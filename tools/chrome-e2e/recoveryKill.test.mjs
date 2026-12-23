// Unit tests of the pure helpers of the CIB-42 kill-recovery run. Run with: node --test tools/chrome-e2e/recoveryKill.test.mjs
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { awaitMarker, raceWithTimeout, trackChild } from "./readyMarker.mjs";
import {
  accountingProblems,
  cleanupTracked,
  expectedAfterKill,
  GOALS,
  installSignalHandlers,
  isForbiddenPort,
  launchGuarded,
  PUT_PHASES,
  parseArgs,
  parseDevToolsActivePort,
  readDebugWsUrl,
  recoveryProblems,
  summarize,
  visibilityProblems,
} from "./recoveryKillLib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("PUT_PHASES equals the store's list, in order", () => {
  const src = readFileSync(path.join(here, "..", "..", "apps", "extension", "src", "store", "shardStore.ts"), "utf8");
  const body = /export const PUT_PHASES = \[([^\]]*)\]/.exec(src)?.[1] ?? "";
  assert.deepEqual(
    [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]),
    PUT_PHASES,
  );
});

test("parseArgs requires --out, accepts known phases only and keeps store order", () => {
  assert.deepEqual(parseArgs(["--out", "r.json"]), { out: "r.json", phases: PUT_PHASES });
  assert.deepEqual(parseArgs(["--out", "r.json", "--phase", "published", "--phase", "planned"]).phases, [
    "planned",
    "published",
  ]);
  assert.throws(() => parseArgs([]), /usage/);
  assert.throws(() => parseArgs(["--out", "r.json", "--phase", "nope"]), /unknown/);
  assert.throws(() => parseArgs(["--out"]), /incomplete/);
});

test("the campaign's ports stay forbidden", () => {
  for (const p of [9333, 9339, 9340, 3333, 9350]) assert.equal(isForbiddenPort(p), true);
});

test("only a kill after publication leaves the key visible", () => {
  for (const p of PUT_PHASES) assert.equal(expectedAfterKill(p), p === "published" ? "complete" : "absent");
  assert.throws(() => expectedAfterKill("nope"), /unknown/);
});

test("recoveryProblems tolerates writing residue, flags torn publications and orphans", () => {
  const ok = recoveryProblems({
    manifests: [
      { id: "a", state: "complete", shardCount: 2 },
      { id: "w", state: "writing", shardCount: 2 },
    ],
    shardCounts: { a: 2, w: 1 },
  });
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.residue.length, 1);
  const strict = recoveryProblems(
    { manifests: [{ id: "w", state: "writing", shardCount: 2 }], shardCounts: { w: 2 } },
    { allowWriting: false },
  );
  assert.match(strict.problems[0], /writing record left/);
  const bad = recoveryProblems({
    manifests: [{ id: "a", state: "complete", shardCount: 3 }],
    shardCounts: { a: 2, z: 1 },
  });
  assert.equal(bad.problems.length, 2);
  assert.match(bad.problems.join(";"), /2 shards stored, manifest says 3/);
  assert.match(bad.problems.join(";"), /orphan shards.*z/);
});

test("visibilityProblems judges each side of the publication point", () => {
  const whole = [
    { ok: true, match: true },
    { ok: true, match: true },
  ];
  assert.deepEqual(visibilityProblems("published", { listed: true, shards: whole }), []);
  assert.equal(visibilityProblems("published", { listed: false, shards: whole }).length, 1);
  assert.match(
    visibilityProblems("published", { listed: true, shards: [whole[0], { ok: true, match: false }] })[0],
    /1 of 2/,
  );
  const none = [{ ok: false }, { ok: false }];
  assert.deepEqual(visibilityProblems("tx2-publishing", { listed: false, shards: none }), []);
  assert.equal(visibilityProblems("tx1-committed", { listed: true, shards: whole }).length, 2);
});

test("accountingProblems compares the byte total, manifests and shards with a clean run", () => {
  const raw = {
    manifests: [
      { id: "a", state: "complete", bytes: 10 },
      { id: "b", state: "complete", bytes: 20 },
    ],
    shardCounts: { a: 1, b: 2 },
  };
  const expected = { bytes: 30, snapshots: 2, shards: 3 };
  assert.deepEqual(accountingProblems({ totalBytes: 30, raw, expected }), []);
  assert.equal(accountingProblems({ totalBytes: 40, raw, expected }).length, 2);
  assert.match(
    accountingProblems({ totalBytes: 30, raw: { ...raw, shardCounts: { a: 1, b: 2, z: 4 } }, expected })[0],
    /7 shards/,
  );
});

const ranAll = PUT_PHASES.map((phase) => ({ id: `kill-at-${phase}`, phase, status: "RAN" }));
const passAll = PUT_PHASES.map((phase) => ({ case: `kill-at-${phase}`, status: "PASS" }));

test("summarize: a case that never reached its boundary is never PASS", () => {
  const full = summarize({ assertions: passAll, cases: ranAll });
  assert.equal(full.outcome, "complete");
  assert.equal(full.verdict, "PASS");
  assert.deepEqual(full.phasesNotSelected, []);
  const notRun = summarize({
    assertions: passAll,
    cases: [...ranAll.slice(1), { ...ranAll[0], status: "NOT_RUN" }],
  });
  assert.equal(notRun.outcome, "incomplete");
  assert.equal(notRun.verdict, "NOT_RUN");
  assert.equal(notRun.phaseVerdicts.planned, "NOT_RUN");
  assert.equal(summarize({ assertions: [{ status: "FAIL" }], cases: ranAll }).verdict, "FAIL");
  assert.equal(summarize({ assertions: [], cases: [{ status: "ERROR", phase: "planned" }] }).verdict, "FAIL");
});

test("summarize: a --phase subset is incomplete and NOT_VERIFIED, PASS only for the phases it ran", () => {
  const phases = ["planned", "published"];
  const cases = ranAll.filter((c) => phases.includes(c.phase));
  const sub = summarize({ assertions: passAll.filter((a) => cases.some((c) => c.id === a.case)), cases, phases });
  assert.equal(sub.outcome, "incomplete");
  assert.equal(sub.verdict, "NOT_VERIFIED");
  assert.deepEqual(sub.phasesNotSelected, ["evicted", "tx1-writing", "tx1-committed", "tx2-publishing"]);
  assert.deepEqual(sub.phaseVerdicts, {
    planned: "PASS",
    evicted: "NOT_RUN",
    "tx1-writing": "NOT_RUN",
    "tx1-committed": "NOT_RUN",
    "tx2-publishing": "NOT_RUN",
    published: "PASS",
  });
  const failing = summarize({
    assertions: [{ case: "kill-at-planned", status: "FAIL" }],
    cases: [cases[0]],
    phases: ["planned"],
  });
  assert.equal(failing.verdict, "FAIL");
  assert.equal(failing.phaseVerdicts.planned, "FAIL");
});

test("parseDevToolsActivePort accepts a whole file and refuses a half-written one", () => {
  assert.deepEqual(parseDevToolsActivePort("9222\n/devtools/browser/abc-1\n"), {
    port: 9222,
    wsPath: "/devtools/browser/abc-1",
  });
  for (const bad of [
    "",
    "9222",
    "9222\n",
    "9222\n/other/x",
    "9222\n/devtools/",
    "0\n/devtools/browser/a",
    "70000\n/devtools/browser/a",
    "92x\n/devtools/browser/a",
    "\n/devtools/browser/a",
  ])
    assert.throws(() => parseDevToolsActivePort(bad), /invalid DevToolsActivePort/, JSON.stringify(bad));
});

test("readDebugWsUrl retries a half-written file, is bounded, and refuses forbidden ports at once", async () => {
  const reads = ["", "9222", "9222\n", "9222\n/devtools/browser/ok"];
  let n = 0;
  let slept = 0;
  const url = await readDebugWsUrl({
    read: () => reads[n++],
    sleep: async () => {
      slept++;
    },
  });
  assert.equal(url, "ws://127.0.0.1:9222/devtools/browser/ok");
  assert.equal(slept, 3);
  let calls = 0;
  await assert.rejects(
    readDebugWsUrl({
      read: () => {
        calls++;
        return "9222";
      },
      sleep: async () => {},
      attempts: 5,
    }),
    /did not expose a valid debug port/,
  );
  assert.equal(calls, 5);
  calls = 0;
  await assert.rejects(
    readDebugWsUrl({
      read: () => {
        calls++;
        return "9333\n/devtools/browser/x";
      },
      sleep: async () => {},
      attempts: 5,
    }),
    /forbidden debug port 9333/,
  );
  assert.equal(calls, 1);
});

const fakeChild = () => {
  const c = new EventEmitter();
  c.signals = [];
  c.kill = (sig) => c.signals.push(sig);
  return c;
};

test("launchGuarded kills only the child it spawned when a post-spawn step fails", async () => {
  const other = fakeChild();
  for (const failAt of ["readWsUrl", "connect", "getVersion"]) {
    const child = fakeChild();
    const children = new Set([other]);
    let closed = 0;
    const cdp = {
      close: () => closed++,
      send: async () => {
        if (failAt === "getVersion") throw new Error("boom getVersion");
        return { product: "X" };
      },
    };
    await assert.rejects(
      launchGuarded({
        spawnChrome: () => child,
        readWsUrl: async () => {
          if (failAt === "readWsUrl") throw new Error("boom readWsUrl");
          return "ws://x";
        },
        connect: async () => {
          if (failAt === "connect") throw new Error("boom connect");
          return cdp;
        },
        children,
      }),
      /boom/,
      failAt,
    );
    assert.deepEqual(child.signals, ["SIGKILL"], failAt);
    assert.equal(children.has(child), false, failAt);
    assert.equal(closed, failAt === "getVersion" ? 1 : 0, failAt);
  }
  assert.deepEqual(other.signals, []);
});

test("launchGuarded keeps a healthy child alive and tracked", async () => {
  const child = fakeChild();
  const children = new Set();
  const r = await launchGuarded({
    spawnChrome: () => child,
    readWsUrl: async () => "ws://x",
    connect: async () => ({ send: async () => ({ product: "Chrome/1" }), close() {} }),
    children,
  });
  assert.equal(r.product, "Chrome/1");
  assert.deepEqual(child.signals, []);
  assert.equal(children.has(child), true);
  child.emit("exit");
  assert.equal(children.has(child), false);
});

test("cleanupTracked kills tracked children and removes tracked profiles, surviving errors", () => {
  const a = fakeChild();
  const b = fakeChild();
  b.kill = () => {
    throw new Error("gone");
  };
  const children = new Set([a, b]);
  const profiles = new Set(["/p1", "/p2"]);
  const removed = [];
  cleanupTracked({ children, profiles, rm: (p) => removed.push(p) });
  assert.deepEqual(a.signals, ["SIGKILL"]);
  assert.deepEqual(removed, ["/p1", "/p2"]);
  assert.equal(children.size + profiles.size, 0);
});

test("installSignalHandlers installs once and exits non-zero after cleanup", () => {
  const proc = new EventEmitter();
  const exits = [];
  proc.exit = (c) => exits.push(c);
  let cleaned = 0;
  assert.equal(installSignalHandlers({ proc, cleanup: () => cleaned++ }), true);
  assert.equal(installSignalHandlers({ proc, cleanup: () => cleaned++ }), false);
  assert.equal(proc.listenerCount("SIGINT"), 1);
  assert.equal(proc.listenerCount("SIGTERM"), 1);
  proc.emit("SIGINT");
  proc.emit("SIGTERM");
  assert.equal(cleaned, 2);
  assert.deepEqual(exits, [130, 143]);
});

test("the runner wires the tracked set, the signal handlers and the guarded launch", () => {
  const src = readFileSync(path.join(here, "recoveryKillRun.mjs"), "utf8");
  assert.match(src, /installSignalHandlers\(\{\s*proc: process/);
  assert.match(src, /launchGuarded\(/);
  assert.match(src, /readDebugWsUrl\(/);
  assert.match(src, /summarize\(\{ assertions, cases, phases \}\)/);
  assert.match(src, /tempProfiles\.add\(profile\)/);
});

test("the runner installs its signal cleanup before the first temp dir exists and tracks the store bundle dir", () => {
  const src = readFileSync(path.join(here, "recoveryKillRun.mjs"), "utf8");
  const handlers = src.indexOf("installSignalHandlers({ proc: process");
  const bundle = src.indexOf('mkdtempSync(path.join(tmpdir(), "cbx-kill-bundle-"))');
  assert.ok(handlers > 0 && bundle > 0, "both statements exist");
  assert.ok(
    handlers < bundle,
    "handlers are installed before the bundle dir is created (no unguarded window during the vite build)",
  );
  assert.match(src, /tempProfiles\.add\(bundleDir\)/);
  assert.match(src, /process\.on\("exit", cleanupAll\)/);
});

test("a real SIGTERM or SIGINT removes a tracked temp dir and exits 143 or 130 (CIB-42 leaked temp bundle on signal)", async () => {
  const { spawn } = await import("node:child_process");
  const { mkdtempSync, existsSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const lib = path.join(here, "recoveryKillLib.mjs");
  for (const [sig, code] of [
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ]) {
    const work = mkdtempSync(path.join(tmpdir(), "cbx-sigtest-"));
    const marker = path.join(work, "ready");
    const script = path.join(work, "child.mjs");
    // The child publishes its readiness atomically (temporary file, then rename) as `<bundle>\n`; the parent accepts only a complete record
    // (readyMarker.mjs), so it never reads a marker that exists but is not yet written.
    writeFileSync(
      script,
      `import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanupTracked, installSignalHandlers } from ${JSON.stringify(lib)};
const dirs = new Set();
const cleanup = () => cleanupTracked({ children: new Set(), profiles: dirs, rm: (p) => rmSync(p, { recursive: true, force: true }) });
installSignalHandlers({ proc: process, cleanup });
const bundle = mkdtempSync(path.join(tmpdir(), "cbx-kill-bundle-"));
dirs.add(bundle);
writeFileSync(${JSON.stringify(`${marker}.tmp`)}, bundle + "\\n");
renameSync(${JSON.stringify(`${marker}.tmp`)}, ${JSON.stringify(marker)});
setInterval(() => {}, 1000);
`,
    );
    const child = spawn(process.execPath, [script], { stdio: ["ignore", "ignore", "pipe"] });
    // trackChild also listens for 'error': a failed spawn may never emit 'exit' and would otherwise be an unhandled error.
    const tracked = trackChild(child);
    try {
      const ready = await awaitMarker({
        read: () => {
          try {
            return readFileSync(marker, "utf8");
          } catch (error) {
            if (error?.code === "ENOENT") return undefined;
            throw error;
          }
        },
        childExit: tracked.state,
        now: () => performance.now(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        timeoutMs: 10_000,
      });
      assert.ok(ready.ok, `the child announced readiness: ${JSON.stringify(ready)} ${tracked.stderr()}`);
      const bundle = ready.value;
      assert.ok(existsSync(bundle), "the child created and tracked its temp dir");
      child.kill(sig);
      const raced = await raceWithTimeout(tracked.exited, 10_000);
      assert.equal(raced.timedOut, false, "the child exits after the signal");
      assert.equal(raced.value.error, undefined, "the child did not fail to run");
      assert.equal(raced.value.code, code);
      assert.equal(existsSync(bundle), false, "the tracked temp dir is gone after " + sig);
    } finally {
      // Whatever failed above, this test never leaves its own interval child running.
      if (tracked.state() === null) child.kill("SIGKILL");
    }
    rmSync(work, { recursive: true, force: true });
  }
});

test("goals this harness does not prove are never reported as proven", () => {
  for (const id of ["service-worker-terminate", "offscreen-close", "cancel-ack-250ms", "kill-at-analyzer-boundaries"])
    assert.match(GOALS[id], /^NOT_RUN/);
});

test("the runner kills the exact started PID and relaunches on the same profile", () => {
  const src = readFileSync(path.join(here, "recoveryKillRun.mjs"), "utf8");
  assert.match(src, /first\.chrome\.kill\("SIGKILL"\)/);
  assert.equal(src.match(/= await launch\(profile\)/g)?.length, 2);
  assert.doesNotMatch(src, /pkill|killall|process\.kill/);
});
