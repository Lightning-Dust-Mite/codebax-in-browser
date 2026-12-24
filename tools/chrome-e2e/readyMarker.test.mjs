// node --test tools/chrome-e2e/readyMarker.test.mjs: deterministic proofs of the readiness-marker protocol (CIB-42 signal test).
// Pure fakes only: no real files, processes, signals or timers.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  awaitMarker,
  CHILD_MAX_LIFE_MS,
  fixtureSource,
  parseMarker,
  raceWithTimeout,
  trackChild,
  withBoundedChild,
} from "./readyMarker.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const BUNDLE = "/var/folders/xw/T/cbx-kill-bundle-FSBqb5";
const COMPLETE = `${BUNDLE}\n`;

/** A fake clock: sleep advances now, and every sleep is counted. */
const clock = () => {
  const c = { t: 0, sleeps: 0, reads: 0 };
  c.now = () => c.t;
  c.sleep = async (ms) => {
    c.sleeps += 1;
    c.t += ms;
  };
  return c;
};
/** read() that returns the scripted values in order, then repeats the last one. */
const script = (c, values) => () => {
  const v = values[Math.min(c.reads, values.length - 1)];
  c.reads += 1;
  if (v instanceof Error) throw v;
  return v;
};
/** childExit() that returns the scripted values in order (null while running), then repeats the last one. */
const exits = (values) => {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
};
const run = (c, readValues, exitValues = [null], opts = {}) =>
  awaitMarker({ read: script(c, readValues), childExit: exits(exitValues), now: c.now, sleep: c.sleep, ...opts });

test("parseMarker: only one absolute path followed by a newline is complete", () => {
  assert.deepEqual(parseMarker(COMPLETE), { ok: true, value: BUNDLE });
  const rows = [
    ["", "empty"],
    [BUNDLE, "incomplete"],
    ["/var/fol", "incomplete"],
    ["\n", "malformed"],
    [`${BUNDLE}\nextra\n`, "malformed"],
    [`${BUNDLE}\r\n`, "malformed"],
    [`${BUNDLE}\0\n`, "malformed"],
    ["relative/dir\n", "relative"],
    [undefined, "not-text"],
    [null, "not-text"],
    [42, "not-text"],
    [Buffer.from(COMPLETE), "not-text"],
  ];
  for (const [text, reason] of rows) assert.deepEqual(parseMarker(text), { ok: false, reason }, JSON.stringify(text));
});

test("a complete marker that is already there is accepted without sleeping", async () => {
  const c = clock();
  assert.deepEqual(await run(c, [COMPLETE]), { ok: true, value: BUNDLE });
  assert.equal(c.sleeps, 0);
});

test("a delayed, partial write is never accepted early: absent, empty, partial, then complete", async () => {
  const c = clock();
  const r = await run(c, [undefined, undefined, "", "/var/fol", COMPLETE]);
  assert.deepEqual(r, { ok: true, value: BUNDLE });
  assert.equal(c.reads, 5);
  assert.equal(c.sleeps, 4);
});

test("REGRESSION: a zero-length marker (created, not yet written) is not a result; the value is never the empty string", async () => {
  const c = clock();
  const r = await run(c, ["", "", COMPLETE]);
  assert.equal(r.ok, true);
  assert.equal(r.value, BUNDLE);
  assert.notEqual(r.value, "");
  const never = clock();
  const t = await run(never, [""], [null], { timeoutMs: 100, pollMs: 25 });
  assert.deepEqual(t, { ok: false, reason: "timeout", last: "empty" });
});

test("a marker that never gets its newline times out as incomplete", async () => {
  const c = clock();
  assert.deepEqual(await run(c, ["/var/fol", BUNDLE], [null], { timeoutMs: 100, pollMs: 25 }), {
    ok: false,
    reason: "timeout",
    last: "incomplete",
  });
});

test("timeout is bounded: no marker at all ends after the deadline with a bounded number of polls", async () => {
  const c = clock();
  const r = await run(c, [undefined], [null], { timeoutMs: 100, pollMs: 25 });
  assert.deepEqual(r, { ok: false, reason: "timeout", last: "absent" });
  assert.ok(c.t >= 100 && c.t <= 125, `clock ${c.t}`);
  assert.ok(c.sleeps <= 5, `sleeps ${c.sleeps}`);
});

test("a child that exits before any marker is reported at once, not after the timeout", async () => {
  const c = clock();
  const exit = { code: 1, signal: null };
  const r = await run(c, [undefined], [null, null, exit], { timeoutMs: 10_000, pollMs: 25 });
  assert.deepEqual(r, { ok: false, reason: "child-exited", last: "absent", exit });
  assert.equal(c.sleeps, 2);
  assert.ok(c.t < 100, `clock ${c.t}`);
});

test("a child that exits after writing only a partial marker is a child-exited failure that names the partial state", async () => {
  const c = clock();
  const exit = { code: null, signal: "SIGKILL" };
  const r = await run(c, ["/var/fol"], [exit]);
  assert.deepEqual(r, { ok: false, reason: "child-exited", last: "incomplete", exit });
  assert.equal(c.sleeps, 0);
});

test("a marker written just before the child exited is still accepted (exit is sampled before the read)", async () => {
  const c = clock();
  const r = await run(c, [COMPLETE], [{ code: 0, signal: null }]);
  assert.deepEqual(r, { ok: true, value: BUNDLE });
});

test("a read failure other than a missing file ends the wait at once as read-error", async () => {
  const c = clock();
  const r = await run(c, [undefined, new Error("EACCES: permission denied")]);
  assert.deepEqual(r, { ok: false, reason: "read-error", last: "absent", error: "EACCES: permission denied" });
  assert.equal(c.sleeps, 1);
});

test("the loop always terminates: every scripted failure shape ends within timeout / poll + 2 reads", async () => {
  for (const values of [[undefined], [""], ["/x"], [`${BUNDLE}\nmore\n`], ["rel\n"]]) {
    const c = clock();
    const r = await run(c, values, [null], { timeoutMs: 200, pollMs: 25 });
    assert.equal(r.ok, false, JSON.stringify(values));
    assert.ok(c.reads <= 200 / 25 + 2, `${JSON.stringify(values)} reads ${c.reads}`);
  }
});

// ---- deadline semantics: monotonic clock, clamped sleeps, no late success ----

test("a 3 ms timeout against a 25 ms poll sleeps only the 3 ms left and never past the deadline", async () => {
  const c = clock();
  const slept = [];
  const sleep = async (ms) => {
    slept.push(ms);
    await c.sleep(ms);
  };
  const r = await awaitMarker({
    read: () => (c.t >= 25 ? COMPLETE : undefined),
    childExit: () => null,
    now: c.now,
    sleep,
    timeoutMs: 3,
    pollMs: 25,
  });
  assert.deepEqual(r, { ok: false, reason: "timeout", last: "absent" });
  assert.deepEqual(slept, [3]);
  assert.equal(c.t, 3);
});

test("a marker that appears exactly at the deadline is accepted; one a tick later is not", async () => {
  const at = clock();
  const ok = await awaitMarker({
    read: () => (at.t >= 3 ? COMPLETE : undefined),
    childExit: () => null,
    now: at.now,
    sleep: at.sleep,
    timeoutMs: 3,
    pollMs: 25,
  });
  assert.deepEqual(ok, { ok: true, value: BUNDLE });
  const after = clock();
  const late = await awaitMarker({
    read: () => (after.t >= 4 ? COMPLETE : undefined),
    childExit: () => null,
    now: after.now,
    sleep: after.sleep,
    timeoutMs: 3,
    pollMs: 25,
  });
  assert.deepEqual(late, { ok: false, reason: "timeout", last: "absent" });
});

test("a late success is a timeout: a sleep that overshoots the deadline is not followed by a read that accepts the marker", async () => {
  const c = clock();
  let reads = 0;
  const jitter = async (ms) => {
    await c.sleep(ms + 20); // the scheduler wakes 20 ms late
  };
  const r = await awaitMarker({
    read: () => {
      reads += 1;
      return c.t >= 10 ? COMPLETE : undefined;
    },
    childExit: () => null,
    now: c.now,
    sleep: jitter,
    timeoutMs: 3,
    pollMs: 25,
  });
  assert.deepEqual(r, { ok: false, reason: "timeout", last: "absent" });
  assert.equal(reads, 1);
});

test("the deadline is measured on the injected clock only: wall time moving backwards or forwards changes nothing", async () => {
  const realNow = Date.now;
  try {
    Date.now = () => 0; // a frozen wall clock must not matter
    const c = clock();
    const r = await run(c, [undefined], [null], { timeoutMs: 100, pollMs: 25 });
    assert.deepEqual(r, { ok: false, reason: "timeout", last: "absent" });
    Date.now = () => Number.MAX_SAFE_INTEGER; // nor a wall clock jumping forward
    const c2 = clock();
    assert.deepEqual(await run(c2, [undefined, COMPLETE], [null], { timeoutMs: 100, pollMs: 25 }), {
      ok: true,
      value: BUNDLE,
    });
  } finally {
    Date.now = realNow;
  }
});

test("invalid timing configuration is refused up front, not run unbounded", async () => {
  for (const opts of [
    { timeoutMs: -1 },
    { timeoutMs: Number.NaN },
    { pollMs: 0 },
    { pollMs: -5 },
    { pollMs: Number.POSITIVE_INFINITY },
  ]) {
    const c = clock();
    const r = await run(c, [undefined], [null], opts);
    assert.deepEqual(r, { ok: false, reason: "bad-config", last: "absent" }, JSON.stringify(opts));
    assert.equal(c.reads, 0);
  }
});

// ---- child tracking: spawn failure and immediate exit ----

/** A fake child: an EventEmitter with a stderr stream, no process at all. */
const fakeChild = () => Object.assign(new EventEmitter(), { stderr: new EventEmitter() });

test("a spawn failure (an 'error' event, no 'exit') is a terminal state, not an unhandled error", async () => {
  const child = fakeChild();
  const tracked = trackChild(child);
  assert.equal(child.listenerCount("error"), 1);
  assert.equal(tracked.state(), null);
  assert.doesNotThrow(() => child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })));
  assert.deepEqual(tracked.state(), { error: "spawn ENOENT" });
  assert.deepEqual(await tracked.exited, { error: "spawn ENOENT" });
  const c = clock();
  const r = await awaitMarker({
    read: () => undefined,
    childExit: tracked.state,
    now: c.now,
    sleep: c.sleep,
    timeoutMs: 10_000,
  });
  assert.deepEqual(r, { ok: false, reason: "child-exited", last: "absent", exit: { error: "spawn ENOENT" } });
  assert.equal(c.sleeps, 0);
});

test("an exit is recorded once as { code, signal }; a later error or exit does not replace the first terminal state", async () => {
  const child = fakeChild();
  const tracked = trackChild(child);
  child.emit("exit", 143, null);
  child.emit("error", new Error("late"));
  assert.deepEqual(tracked.state(), { code: 143, signal: null });
  assert.deepEqual(await tracked.exited, { code: 143, signal: null });
  const killed = trackChild(Object.assign(new EventEmitter(), { stderr: null }));
  assert.equal(killed.state(), null);
});

test("an immediate exit before any marker is reported at once, with the child's stderr captured", async () => {
  const child = fakeChild();
  const tracked = trackChild(child);
  child.stderr.emit("data", "Error: boom\n");
  child.emit("exit", 1, null);
  const c = clock();
  const r = await awaitMarker({
    read: () => undefined,
    childExit: tracked.state,
    now: c.now,
    sleep: c.sleep,
    timeoutMs: 10_000,
  });
  assert.deepEqual(r, { ok: false, reason: "child-exited", last: "absent", exit: { code: 1, signal: null } });
  assert.equal(c.sleeps, 0);
  assert.equal(tracked.stderr(), "Error: boom\n");
});

test("an immediate exit after a complete marker still yields the marker", async () => {
  const child = fakeChild();
  const tracked = trackChild(child);
  child.emit("exit", 0, null);
  const c = clock();
  const r = await awaitMarker({ read: () => COMPLETE, childExit: tracked.state, now: c.now, sleep: c.sleep });
  assert.deepEqual(r, { ok: true, value: BUNDLE });
});

// ---- the timeout timer must not outlive the race ----

/** Fake timers: nothing really waits; the test fires or clears the timer by hand. */
const fakeTimers = () => {
  const t = { handles: [], cleared: [] };
  t.setTimeout = (fn, ms) => {
    const handle = {
      fn,
      ms,
      unrefd: false,
      unref() {
        this.unrefd = true;
        return this;
      },
    };
    t.handles.push(handle);
    return handle;
  };
  t.clearTimeout = (handle) => t.cleared.push(handle);
  return t;
};

test("a promise that settles first clears the timeout timer, which is unref'd (no 10 s hold on the runner)", async () => {
  const t = fakeTimers();
  const r = await raceWithTimeout(Promise.resolve({ c: 0 }), 10_000, t);
  assert.deepEqual(r, { timedOut: false, value: { c: 0 } });
  assert.equal(t.handles.length, 1);
  assert.equal(t.handles[0].ms, 10_000);
  assert.equal(t.handles[0].unrefd, true);
  assert.deepEqual(t.cleared, [t.handles[0]]);
});

test("when the timer fires first the race reports a timeout and still clears it", async () => {
  const t = fakeTimers();
  const never = new Promise(() => {});
  const pending = raceWithTimeout(never, 10_000, t);
  t.handles[0].fn();
  assert.deepEqual(await pending, { timedOut: true });
  assert.deepEqual(t.cleared, [t.handles[0]]);
});

test("a rejection propagates and the timer is still cleared", async () => {
  const t = fakeTimers();
  await assert.rejects(raceWithTimeout(Promise.reject(new Error("nope")), 10_000, t), /nope/);
  assert.equal(t.cleared.length, 1);
});

// ---- a read that itself crosses the deadline (review of 7ea79352) ----

/** A synchronous read that advances the fake clock by `cost` ms while it runs (a slow filesystem), then returns `value`. */
const slowRead = (c, cost, value) => () => {
  c.t += cost;
  return typeof value === "function" ? value() : value;
};

test("REPRODUCTION: a read that starts at the deadline's edge and finishes after it does not accept the marker it returns", async () => {
  // t=0 first read absent; 2 ms poll; second read starts at t=2 (<= 3 ms deadline), advances the clock to t=4, returns a valid line.
  const c = clock();
  let reads = 0;
  const r = await awaitMarker({
    read: () => {
      reads += 1;
      return reads === 1 ? undefined : slowRead(c, 2, COMPLETE)();
    },
    childExit: () => null,
    now: c.now,
    sleep: c.sleep,
    timeoutMs: 3,
    pollMs: 2,
  });
  assert.equal(reads, 2);
  assert.equal(c.t, 4);
  assert.deepEqual(r, { ok: false, reason: "timeout", last: "late" });
});

test("equality is kept: the same slow read that finishes exactly at the deadline is accepted", async () => {
  const c = clock();
  let reads = 0;
  const r = await awaitMarker({
    read: () => {
      reads += 1;
      return reads === 1 ? undefined : slowRead(c, 1, COMPLETE)();
    },
    childExit: () => null,
    now: c.now,
    sleep: c.sleep,
    timeoutMs: 3,
    pollMs: 2,
  });
  assert.equal(c.t, 3);
  assert.deepEqual(r, { ok: true, value: BUNDLE });
});

test("a late read of an unusable marker is a timeout that names the unusable state; a late read after the child exited names the exit", async () => {
  const c = clock();
  const empty = await awaitMarker({
    read: slowRead(c, 5, ""),
    childExit: () => null,
    now: c.now,
    sleep: c.sleep,
    timeoutMs: 3,
    pollMs: 2,
  });
  assert.deepEqual(empty, { ok: false, reason: "timeout", last: "empty" });
  const d = clock();
  const exit = { code: 0, signal: null };
  const exited = await awaitMarker({
    read: slowRead(d, 5, COMPLETE),
    childExit: () => exit,
    now: d.now,
    sleep: d.sleep,
    timeoutMs: 3,
    pollMs: 2,
  });
  assert.deepEqual(exited, { ok: false, reason: "child-exited", last: "late", exit });
});

test("a read that throws after crossing the deadline is still a read-error", async () => {
  const c = clock();
  const r = await awaitMarker({
    read: () => {
      c.t += 5;
      throw new Error("EIO");
    },
    childExit: () => null,
    now: c.now,
    sleep: c.sleep,
    timeoutMs: 3,
    pollMs: 2,
  });
  assert.deepEqual(r, { ok: false, reason: "read-error", last: "absent", error: "EIO" });
});

test("the signal test uses the protocol: atomic marker write, bounded monotonic wait, tracked child, cleared timers and a guard that never leaves its child running", () => {
  const src = readFileSync(path.join(here, "recoveryKill.test.mjs"), "utf8");
  assert.match(src, /from "\.\/readyMarker\.mjs"/);
  assert.match(src, /awaitMarker\(/);
  assert.match(src, /trackChild\(child\)/);
  assert.match(src, /raceWithTimeout\(/);
  assert.match(src, /performance\.now/);
  const lib = readFileSync(path.join(here, "readyMarker.mjs"), "utf8");
  assert.match(lib, /renameSync\(/);
  assert.doesNotMatch(src, /writeFileSync\(\s*script,\s*`/);
  assert.doesNotMatch(src, /while \(!existsSync\(marker\)/);
  assert.doesNotMatch(src, /Promise\.race\(\[exited/);
  assert.doesNotMatch(src, /now: Date\.now/);
  assert.match(src, /withBoundedChild\(child, tracked, async \(\) => \{/);
  assert.match(src, /fixtureSource\(\{ lib, marker \}\)/);
  assert.doesNotMatch(src, /setInterval\(\(\) => \{\}, 1000\)/);
});

// ---- the child cannot outlive a failed or dead parent without bound, and the parent never leaves its own child running ----

const FIX = { lib: "/repo/tools/chrome-e2e/recoveryKillLib.mjs", marker: "/var/folders/xw/T/cbx-sigtest-AbC123/ready" };

test("fixtureSource: atomic publish, then keepalive, then a bounded self-end that cleans up and exits 99", () => {
  const s = fixtureSource(FIX);
  const at = (needle) => s.indexOf(needle);
  assert.ok(at("installSignalHandlers({ proc: process, cleanup })") > 0);
  assert.ok(at("installSignalHandlers(") < at("mkdtempSync(path.join(tmpdir()"), "handlers before the temp dir exists");
  assert.ok(at("dirs.add(bundle)") < at("writeFileSync("), "the dir is tracked before readiness is announced");
  assert.ok(
    at(`writeFileSync(${JSON.stringify(`${FIX.marker}.tmp`)}`) < at("renameSync("),
    "temporary write, then rename",
  );
  assert.ok(at("renameSync(") < at("setInterval("));
  assert.match(s, /bundle \+ "\\n"/);
  assert.ok(at("setInterval(") < at("setTimeout("));
  const timer = s.slice(at("setTimeout("));
  assert.match(timer, /cleanup\(\);\s*process\.exit\(99\);\s*\}, 120000\);/);
  assert.equal(CHILD_MAX_LIFE_MS, 120_000);
  assert.equal(s.split("setInterval(").length, 2);
  assert.equal(s.split("setTimeout(").length, 2);
  assert.match(s, new RegExp(`from ${JSON.stringify(FIX.lib).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});

test("fixtureSource rejects an unbounded or malformed configuration and generates nothing", () => {
  for (const maxLifeMs of [0, 999, -1, 600_001, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "120000", null, Infinity])
    assert.throws(() => fixtureSource({ ...FIX, maxLifeMs }), RangeError, String(maxLifeMs));
  for (const lib of [undefined, "", "relative/lib.mjs", "/a\nb", "/a\0b", 5])
    assert.throws(() => fixtureSource({ ...FIX, lib }), RangeError, String(lib));
  for (const marker of [undefined, "", "ready", "/a\rb", {}])
    assert.throws(() => fixtureSource({ ...FIX, marker }), RangeError, String(marker));
  assert.match(fixtureSource({ ...FIX, maxLifeMs: 1000 }), /\}, 1000\);/);
  assert.match(fixtureSource({ ...FIX, maxLifeMs: 600_000 }), /\}, 600000\);/);
});

/** A fake child: records kill calls in the shared log; `throwOnKill` simulates a kill that fails. */
const killSpyChild = (log, { throwOnKill = false } = {}) => ({
  kill: (sig) => {
    log.push(`kill:${sig}`);
    if (throwOnKill) throw new Error("ESRCH");
    return true;
  },
});

test("withBoundedChild: success with a terminated child never kills, and returns the body's value", async () => {
  const log = [];
  const v = await withBoundedChild(killSpyChild(log), { state: () => ({ code: 143, signal: null }) }, async () => {
    log.push("body");
    return 42;
  });
  assert.equal(v, 42);
  assert.deepEqual(log, ["body"]);
});

test("withBoundedChild: a readiness failure (partial marker, deadline) kills the still-running child after the body failed, once", async () => {
  for (const scripted of [["", `${BUNDLE}`], ["x"], [undefined]]) {
    const log = [];
    const c = clock();
    let reads = 0;
    const child = killSpyChild(log);
    await assert.rejects(
      withBoundedChild(child, { state: () => null }, async () => {
        const r = await awaitMarker({
          read: () => scripted[Math.min(reads++, scripted.length - 1)],
          childExit: () => null,
          now: c.now,
          sleep: c.sleep,
          timeoutMs: 50,
          pollMs: 10,
        });
        log.push(`marker:${r.ok ? "ok" : r.reason}`);
        assert.ok(r.ok, "the child announced readiness");
      }),
      /announced readiness/,
    );
    assert.deepEqual(log, ["marker:timeout", "kill:SIGKILL"], JSON.stringify(scripted));
  }
});

test("withBoundedChild: an early child exit never kills, and the body's failure propagates unchanged", async () => {
  const log = [];
  const exit = { code: 1, signal: null };
  const c = clock();
  const err = await withBoundedChild(killSpyChild(log), { state: () => exit }, async () => {
    const r = await awaitMarker({
      read: () => undefined,
      childExit: () => exit,
      now: c.now,
      sleep: c.sleep,
      timeoutMs: 50,
      pollMs: 10,
    });
    log.push(`marker:${r.reason}`);
    throw new Error("child exited early");
  }).catch((e) => e);
  assert.match(String(err.message), /child exited early/);
  assert.deepEqual(log, ["marker:child-exited"]);
});

test("withBoundedChild: a body that returns while the child still runs also kills it, after the body finished", async () => {
  const log = [];
  await withBoundedChild(killSpyChild(log), { state: () => null }, async () => {
    log.push("body-start");
    await Promise.resolve();
    log.push("body-end");
  });
  assert.deepEqual(log, ["body-start", "body-end", "kill:SIGKILL"]);
});

test("withBoundedChild: a failing kill neither masks the original failure nor throws by itself", async () => {
  const log = [];
  const err = await withBoundedChild(killSpyChild(log, { throwOnKill: true }), { state: () => null }, async () => {
    throw new Error("original failure");
  }).catch((e) => e);
  assert.match(String(err.message), /original failure/);
  assert.deepEqual(log, ["kill:SIGKILL"]);
  const ok = await withBoundedChild(killSpyChild([], { throwOnKill: true }), { state: () => null }, async () => "fine");
  assert.equal(ok, "fine");
});

test("withBoundedChild with trackChild: the child state turns terminal on exit, error and spawn failure, and the guard follows it", async () => {
  for (const event of [
    ["exit", 0, null],
    ["error", new Error("spawn ENOENT")],
  ]) {
    const log = [];
    const child = Object.assign(new EventEmitter(), killSpyChild(log));
    const tracked = trackChild(child);
    child.emit(...event);
    await withBoundedChild(child, tracked, async () => {});
    assert.deepEqual(log, [], event[0]);
    assert.notEqual(tracked.state(), null);
  }
  const log = [];
  const child = Object.assign(new EventEmitter(), killSpyChild(log));
  const tracked = trackChild(child);
  await withBoundedChild(child, tracked, async () => {});
  assert.deepEqual(log, ["kill:SIGKILL"]);
});
