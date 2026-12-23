// node --test tools/chrome-e2e/readyMarker.test.mjs: deterministic proofs of the readiness-marker protocol (CIB-42 signal test).
// Pure fakes only: no real files, processes, signals or timers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { awaitMarker, parseMarker } from "./readyMarker.mjs";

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

test("the signal test uses the protocol: atomic marker write, bounded wait, and a guard that never leaves its child running", () => {
  const src = readFileSync(path.join(here, "recoveryKill.test.mjs"), "utf8");
  assert.match(src, /from "\.\/readyMarker\.mjs"/);
  assert.match(src, /awaitMarker\(/);
  assert.match(src, /renameSync\(/);
  assert.doesNotMatch(src, /while \(!existsSync\(marker\)/);
  assert.match(src, /finally \{[\s\S]*child\.kill\("SIGKILL"\)/);
});
