import assert from "node:assert/strict";
import { test } from "node:test";
import { createTail, redactLog, withRetry } from "./setupRetry.mjs";

const mkSleep = () => {
  const waits = [];
  return { waits, sleep: async (ms) => void waits.push(ms) };
};

test("withRetry: the first success wins and no wait happens", async () => {
  const { waits, sleep } = mkSleep();
  assert.equal(await withRetry(async () => 7, { sleep }), 7);
  assert.deepEqual(waits, []);
});

test("withRetry: a failure then a success returns the result after one wait and reports the failure", async () => {
  const { waits, sleep } = mkSleep();
  const seen = [];
  const r = await withRetry(
    async (i) => {
      if (i === 0) throw new Error("getManifest undefined");
      return `ok${i}`;
    },
    { tries: 3, waitMs: 50, sleep, onFailure: (i, m) => seen.push([i, m]) },
  );
  assert.equal(r, "ok1");
  assert.deepEqual(waits, [50]);
  assert.deepEqual(seen, [[0, "getManifest undefined"]]);
});

test("withRetry: exhaustion makes exactly `tries` attempts, waits between them only, and throws with every message", async () => {
  const { waits, sleep } = mkSleep();
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        throw new Error(`boom${calls}`);
      },
      { tries: 3, waitMs: 10, sleep },
    ),
    (e) => {
      assert.match(e.message, /failed after 3 attempts: boom3/);
      assert.deepEqual(e.attempts, ["boom1", "boom2", "boom3"]);
      return true;
    },
  );
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 10]);
});

test("withRetry refuses a non-positive tries", async () => {
  await assert.rejects(
    withRetry(async () => 1, { tries: 0, sleep: async () => {} }),
    /tries/,
  );
});

test("createTail keeps only the last maxChars characters", () => {
  const t = createTail(10);
  t.push("abcdef");
  t.push("ghijkl");
  assert.equal(t.text(), "cdefghijkl");
});

test("redactLog removes the home directory and token-shaped strings but keeps the rest", () => {
  const home = ["", "fake", "home"].join("/");
  const pat = ["gh", "p_", "abcdefghij1234"].join("");
  const out = redactLog(`err at ${home}/p/file ${pat} token=abc123 Authorization: Bearer zzz plain`, home);
  assert.ok(!out.includes(home));
  assert.ok(!out.includes(pat));
  assert.ok(!out.includes("abc123"));
  assert.ok(out.includes("~/p/file") && out.includes("plain"));
});
