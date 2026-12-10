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

test("withRetry: the default is 3 attempts", async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        throw new Error("x");
      },
      { sleep: async () => {} },
    ),
  );
  assert.equal(calls, 3);
});

const home = ["", "fake", "home"].join("/");
const ghp = ["gh", "p_", "abcdefghij1234567890"].join("");
const redacted = (s) => redactLog(s, home);

test("redactLog: the whole value after Authorization / Bearer / Basic is replaced, not only the scheme", () => {
  for (const line of [
    "Authorization: Bearer zzzSECRET1",
    "authorization=Basic dXNlcjpwYXNz",
    "Proxy-Authorization: Basic dXNlcjpwYXNz",
    "Authorization: rawSchemelessValue9",
    "sent header bearer zzzSECRET1 end",
    "using Basic dXNlcjpwYXNz now",
  ]) {
    const out = redacted(line);
    assert.ok(!/zzzSECRET1|dXNlcjpwYXNz|rawSchemelessValue9/.test(out), `${line} -> ${out}`);
    assert.ok(out.includes("[redacted]"));
  }
});

test("redactLog: Cookie and Set-Cookie values, token assignments, gh tokens and the home path are removed; plain text stays", () => {
  const out = redacted(
    `Cookie: sid=abc123; other=zz\nSet-Cookie: s=qq999; HttpOnly\naccess_token=tok777 password: hunter2 ${ghp} at ${home}/p/file plain`,
  );
  for (const leak of ["abc123", "zz\n", "qq999", "tok777", "hunter2", ghp, home])
    assert.ok(!out.includes(leak), `leaked ${leak}: ${out}`);
  assert.ok(out.includes("~/p/file") && out.includes("plain"));
  assert.ok(out.split("\n").length === 3, "line structure kept");
});

test("redactLog: text without credentials is unchanged", () => {
  assert.equal(redacted("ERROR:gpu_init.cc(1) failed to init"), "ERROR:gpu_init.cc(1) failed to init");
});
