import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  assertPortsFree,
  childRunning,
  installReaper,
  killOnExit,
  parsePs,
  pidIsSpawnedChrome,
  probePort,
  readPs,
  removeOwnProfile,
  terminateOwn,
} from "./chromeGuard.mjs";

const listenOn = (host) =>
  new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen({ port: 0, host }, () => resolve(srv));
  });
const close = (srv) => new Promise((r) => srv.close(r));

test("probePort: a bound port is in-use, a released one is free (real sockets on loopback)", {
  timeout: 10_000,
}, async () => {
  const srv = await listenOn("127.0.0.1");
  const { port } = srv.address();
  try {
    assert.equal(await probePort(port, "127.0.0.1"), "in-use");
  } finally {
    await close(srv);
  }
  assert.equal(await probePort(port, "127.0.0.1"), "free");
});

test("assertPortsFree: an occupied port fails fast naming the port; free ports pass", { timeout: 10_000 }, async () => {
  const srv = await listenOn("127.0.0.1");
  const { port } = srv.address();
  try {
    await assert.rejects(
      assertPortsFree({ PORT: port }, { hosts: ["127.0.0.1"] }),
      (e) => /already bound/.test(e.message) && e.message.includes(`PORT ${port} (127.0.0.1)`),
    );
  } finally {
    await close(srv);
  }
  await assertPortsFree({ PORT: port }, { hosts: ["127.0.0.1"] });
});

test("assertPortsFree: names every busy port, skips an address family that does not exist, refuses a non-port", async () => {
  const probe = async (port, host) =>
    host === "::1" ? "unavailable" : port === 9001 || port === 9002 ? "in-use" : "free";
  await assert.rejects(
    assertPortsFree({ PORT: 9001, TLS_PORT: 9002, OTHER: 9003 }, { probe, hosts: ["127.0.0.1", "::1"] }),
    (e) => e.message.includes("PORT 9001") && e.message.includes("TLS_PORT 9002") && !e.message.includes("OTHER"),
  );
  await assertPortsFree({ A: 9003 }, { probe, hosts: ["127.0.0.1", "::1"] });
  await assert.rejects(assertPortsFree({ PORT: Number.NaN }, { probe }), /not a valid port/);
  await assert.rejects(assertPortsFree({ PORT: 70000 }, { probe }), /not a valid port/);
});

// A fake ChildProcess: running until a signal in `dies` arrives; every kill() is recorded.
const fakeChild = ({ pid = 4242, exitCode = null, signalCode = null, dies = [] } = {}) => {
  const c = { pid, exitCode, signalCode, sent: [] };
  c.kill = (sig) => {
    c.sent.push(sig);
    if (dies.includes(sig)) c.signalCode = sig;
    return true;
  };
  return c;
};
const noSleep = async () => {};

test("terminateOwn: SIGTERM through the handle when it exits; nothing else is signalled", async () => {
  const c = fakeChild({ dies: ["SIGTERM"] });
  assert.equal(await terminateOwn(c, { isOwn: () => true, sleep: noSleep }), true);
  assert.deepEqual(c.sent, ["SIGTERM"]);
  assert.equal(childRunning(c), false);
});

test("terminateOwn: SIGKILL only after the grace period and only while the PID is verifiably ours; throws if still running", async () => {
  const c = fakeChild({ dies: ["SIGKILL"] });
  assert.equal(await terminateOwn(c, { isOwn: () => true, sleep: noSleep, graceMs: 300, stepMs: 100 }), true);
  assert.deepEqual(c.sent, ["SIGTERM", "SIGKILL"]);
  const immortal = fakeChild();
  await assert.rejects(
    terminateOwn(immortal, { isOwn: () => true, sleep: noSleep, graceMs: 200, stepMs: 100 }),
    /still running after SIGKILL/,
  );
});

test("terminateOwn: a child that already exited is never signalled (PID reuse), whatever the identity check says", async () => {
  for (const done of [{ exitCode: 0 }, { exitCode: 1 }, { signalCode: "SIGSEGV" }]) {
    const c = fakeChild(done);
    assert.equal(await terminateOwn(c, { isOwn: () => true, sleep: noSleep }), false);
    assert.deepEqual(c.sent, [], `exited ${JSON.stringify(done)}`);
  }
});

test("terminateOwn: PID reuse simulation (running, but the command line differs) is refused before SIGKILL", async () => {
  const c = fakeChild();
  await assert.rejects(
    terminateOwn(c, { isOwn: () => false, sleep: noSleep, graceMs: 200, stepMs: 100 }),
    /no longer looks like the Chrome/,
  );
  assert.ok(!c.sent.includes("SIGKILL"));
});

test("terminateOwn: pid 0, 1, negatives and non-integers are refused without signalling", async () => {
  for (const pid of [0, 1, -4242, 1.5, Number.NaN, undefined, null, "4242"]) {
    const c = fakeChild();
    c.pid = pid;
    await assert.rejects(terminateOwn(c, { isOwn: () => true, sleep: noSleep }), /refusing to signal/, String(pid));
    assert.deepEqual(c.sent, []);
  }
});

test("killOnExit: SIGKILLs only a running, verified child; an exited or foreign one is left alone", () => {
  const run = fakeChild();
  killOnExit(run, () => true);
  assert.deepEqual(run.sent, ["SIGKILL"]);
  const foreign = fakeChild();
  killOnExit(foreign, () => false);
  assert.deepEqual(foreign.sent, []);
  const gone = fakeChild({ exitCode: 0 });
  killOnExit(gone, () => true);
  assert.deepEqual(gone.sent, []);
  const init = fakeChild({ pid: 1 });
  killOnExit(init, () => true);
  assert.deepEqual(init.sent, []);
});

const PS =
  "Thu Dec 11 02:54:40 2026 /opt/chrome/chrome --user-data-dir=/tmp/prof-A --remote-debugging-port=9563 about:blank\n";
const T0 = Date.parse("Thu Dec 11 02:54:40 2026");

test("pidIsSpawnedChrome: matches our profile and a start not before the spawn; rejects another command, an older start, ps failure", () => {
  const spawn = { profile: "/tmp/prof-A", spawnedAtMs: T0 + 500 };
  assert.equal(
    pidIsSpawnedChrome(1, spawn, () => PS),
    true,
  );
  assert.equal(
    pidIsSpawnedChrome(1, { ...spawn, profile: "/tmp/prof-B" }, () => PS),
    false,
    "different profile = reused pid",
  );
  assert.equal(
    pidIsSpawnedChrome(1, spawn, () => "Thu Dec 11 02:54:40 2026 /usr/bin/vim notes.txt\n"),
    false,
  );
  assert.equal(
    pidIsSpawnedChrome(1, { ...spawn, spawnedAtMs: T0 + 3_600_000 }, () => PS),
    false,
    "started long before the spawn",
  );
  assert.equal(
    pidIsSpawnedChrome(1, spawn, () => ""),
    false,
  );
  assert.equal(
    pidIsSpawnedChrome(1, spawn, () => {
      throw new Error("ps failed");
    }),
    false,
  );
  assert.equal(parsePs("garbage"), null);
});

test("readPs: ps runs in the C locale whatever the ambient locale is (the injected exec sees LC_ALL=C)", () => {
  const seen = [];
  const prior = { LC_ALL: process.env.LC_ALL, LANG: process.env.LANG };
  process.env.LC_ALL = "en_AU.UTF-8";
  process.env.LANG = "en_AU.UTF-8";
  try {
    const out = readPs(4242, (cmd, args, opts) => {
      seen.push({ cmd, args, opts });
      return PS;
    });
    assert.equal(out, PS);
  } finally {
    for (const [k, v] of Object.entries(prior))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
  assert.equal(seen.length, 1);
  assert.deepEqual([seen[0].cmd, seen[0].args], ["ps", ["-o", "lstart=,command=", "-p", "4242"]]);
  assert.equal(seen[0].opts.env.LC_ALL, "C", "the locale is forced, not inherited");
  assert.equal(seen[0].opts.encoding, "utf8");
});

test("isOwn is true for a real child under both LANG values (a localized ps date such as 'Fri 11 Dec 03:57:03 2026' must not break it)", async () => {
  const profile = `/tmp/cbx-locale-test-${process.pid}`;
  for (const lang of ["C", "en_AU.UTF-8"]) {
    const prior = { LC_ALL: process.env.LC_ALL, LANG: process.env.LANG };
    process.env.LANG = lang;
    process.env.LC_ALL = lang;
    const spawnedAtMs = Date.now();
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)", "--", `--user-data-dir=${profile}`], {
      stdio: "ignore",
    });
    try {
      assert.ok(Number.isInteger(child.pid));
      const isOwn = () => pidIsSpawnedChrome(child.pid, { profile, spawnedAtMs }, readPs);
      let own = false;
      for (let i = 0; i < 20 && !own; i++) {
        own = isOwn();
        if (!own) await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(own, true, `LANG=${lang}`);
      assert.equal(pidIsSpawnedChrome(child.pid, { profile: `${profile}-other`, spawnedAtMs }, readPs), false);
    } finally {
      child.kill("SIGKILL");
      for (const [k, v] of Object.entries(prior))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  }
});

test("probePort: EADDRINUSE and EACCES are in-use; any other bind error (no such address family) is unavailable", async () => {
  const failing = (code) => () => {
    const handlers = {};
    return {
      once: (ev, fn) => {
        handlers[ev] = fn;
      },
      listen: () => queueMicrotask(() => handlers.error(Object.assign(new Error(code), { code }))),
      close: () => {},
    };
  };
  assert.equal(await probePort(9, "127.0.0.1", { listen: failing("EADDRINUSE") }), "in-use");
  assert.equal(await probePort(9, "127.0.0.1", { listen: failing("EACCES") }), "in-use");
  assert.equal(await probePort(9, "::1", { listen: failing("EADDRNOTAVAIL") }), "unavailable");
});

// ---- wiring of tierATiming.mjs (it needs a browser to run, so the call sites are pinned from its source) --------------------------------
const driver = fs.readFileSync(new URL("./tierATiming.mjs", import.meta.url), "utf8");
const body = (name) => {
  const i = driver.indexOf(name);
  assert.ok(i >= 0, `${name} exists`);
  return driver.slice(i, i + 20000);
};

test("wiring: launch refuses occupied PORT before it creates a profile or spawns Chrome", () => {
  const launch = body("async function launch(");
  const a = launch.indexOf("assertPortsFree({ PORT })");
  assert.ok(a >= 0);
  assert.ok(a < launch.indexOf("mkdtempSync") && a < launch.indexOf("spawn(CHROME_BIN"));
});

test("wiring: phaseCancelLoad checks PORT and TLS_PORT before the fixture server binds and before setup", () => {
  const ph = body("async function phaseCancelLoad(");
  const a = ph.indexOf("assertPortsFree({ PORT, TLS_PORT");
  assert.ok(a >= 0);
  assert.ok(a < ph.indexOf("startCancelServer(") && a < ph.indexOf("await setup("));
});

test("wiring: quit and the exit hook go through the child handle and the identity check, never process.kill(pid)", () => {
  const launch = body("async function launch(");
  assert.match(launch, /terminateOwn\(child, \{ isOwn, sleep \}\)/);
  assert.match(launch, /killOnExit\(child, isOwn\)/);
  assert.doesNotMatch(driver, /process\.kill\(/);
});

test("wiring: the last run's slot is settled by withFinalSlot after the loop, with a failed probe treated as false", () => {
  const ph = body("async function phaseCancelLoad(");
  assert.match(ph, /withFinalSlot\(runs, reply\)/);
  assert.ok(ph.indexOf("withFinalSlot(") > ph.indexOf("for (const item of schedule)"));
  assert.match(ph, /catch \(e\) \{[^}]*final slot probe failed/s);
});

test("wiring: the run record takes its phases from the worker's fire record (phaseFields), never from the poll", () => {
  const ph = body("async function phaseCancelLoad(");
  assert.match(
    ph,
    /phaseFields\(\{\s*polled: seen,\s*atDue: x\.fire\?\.phaseAtDue \?\? null,\s*atFire: x\.fire\?\.phaseAtFire \?\? null,\s*roundtrip: x\.fire\?\.roundtripPhase \?\? null,\s*source: x\.fire\?\.phaseSource,?\s*\}\)/,
  );
  assert.doesNotMatch(ph, /phaseAtFire: seen/);
  assert.ok(ph.indexOf("__cbx.watchPhases()") >= 0, "the driver installs the phase marks");
  assert.ok(ph.indexOf("__cbx.watchPhases()") < ph.indexOf("for (const item of schedule)"));
  const sw = fs.readFileSync(new URL("./swHarness.ts", import.meta.url), "utf8");
  assert.match(sw, /phaseSource: "worker-at-fire",/);
  assert.doesNotMatch(sw, /registryPhaseSource|registryPhase\b/);
  assert.match(sw, /firedPerfMs/);
});

test("wiring: the fire callback reads the marks synchronously before anything is awaited; armFire resets them", () => {
  const sw = fs.readFileSync(new URL("./swHarness.ts", import.meta.url), "utf8");
  const arm = sw.slice(sw.indexOf("armFire(input"));
  const reset = arm.indexOf("phaseMarks.reset()");
  const timer = arm.indexOf("setTimeout(() => {");
  assert.ok(reset >= 0 && timer > reset, "reset before the timer is armed");
  const atFire = arm.indexOf("phaseMarks.current()");
  const atDue = arm.indexOf("phaseMarks.phaseAt(dueAt)");
  const query = arm.search(/tabs\s*\.query/);
  assert.ok(query > 0, "the first await is the tab query");
  assert.ok(atFire > timer && atDue > timer, "read inside the timer callback");
  assert.ok(atFire < query && atDue < query, "read before the first await");
});

test("wiring: the three wrapped globals mark and then delegate unchanged", () => {
  const sw = fs.readFileSync(new URL("./swHarness.ts", import.meta.url), "utf8");
  const w = sw.slice(sw.indexOf("watchPhases()"), sw.indexOf("armFire(input"));
  assert.match(w, /phaseMarks\.mark\("extracting"\);\s*return Reflect\.construct\(target, args, newTarget\)/);
  assert.match(
    w,
    /isSnapshotTarballUrl\(args\[0\]\)\) phaseMarks\.mark\("downloading"\);\s*return Reflect\.apply\(realFetch, this, args\)/,
  );
  assert.match(w, /phaseMarks\.mark\("indexing"\);\s*return Reflect\.apply\(realDigest, this, args\)/);
});

test("removeOwnProfile: removes a cbx-chrome-profile-* dir directly under the temp dir, nothing else", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-guard-test-"));
  try {
    const own = path.join(tmp, "cbx-chrome-profile-abc");
    const other = path.join(tmp, "chrome-profile-founder");
    const nested = path.join(tmp, "sub", "cbx-chrome-profile-x");
    for (const d of [own, other, nested]) fs.mkdirSync(d, { recursive: true });
    assert.equal(removeOwnProfile(other, { tmp }), false);
    assert.equal(removeOwnProfile(nested, { tmp }), false);
    assert.equal(removeOwnProfile("", { tmp }), false);
    assert.equal(removeOwnProfile(null, { tmp }), false);
    assert.ok(fs.existsSync(other) && fs.existsSync(nested));
    assert.equal(removeOwnProfile(own, { tmp }), true);
    assert.equal(fs.existsSync(own), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("installReaper: exit SIGKILLs only an own running child and removes the profile; signals call onSignal; dispose detaches", () => {
  const proc = new EventEmitter();
  const kills = [];
  const child = { pid: 4242, exitCode: null, signalCode: null, kill: (s) => kills.push(s) };
  const removed = [];
  const signals = [];
  let own = true;
  const dispose = installReaper(proc, {
    child,
    isOwn: () => own,
    profile: "/nonexistent/cbx-chrome-profile-zzz",
    onSignal: (n) => signals.push(n),
    rm: (p) => removed.push(p),
  });
  proc.emit("SIGINT");
  proc.emit("SIGTERM");
  assert.deepEqual(signals, ["SIGINT", "SIGTERM"]);
  assert.deepEqual(kills, []);
  own = false; // identity mismatch (reused pid): no SIGKILL
  proc.emit("exit");
  assert.deepEqual(kills, []);
  own = true;
  proc.emit("exit");
  assert.deepEqual(kills, ["SIGKILL"]);
  dispose();
  assert.equal(proc.listenerCount("exit") + proc.listenerCount("SIGINT") + proc.listenerCount("SIGTERM"), 0);
});

test("wiring: run.mjs reaps its Chrome through the guard (no bare chrome.kill) and removes its profile", () => {
  const src = fs.readFileSync(new URL("./run.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /chrome\??\.kill\(/);
  assert.match(src, /installReaper\(process,/);
  assert.match(src, /terminateOwn\(chrome,/);
  assert.match(src, /removeOwnProfile\(chromeProfile\)/);
});
