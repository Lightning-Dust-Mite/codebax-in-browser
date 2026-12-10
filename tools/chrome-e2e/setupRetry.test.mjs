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

test("redactLog: JSON, single-quoted, nested, escaped-quote and URL-query forms lose the whole value", () => {
  const forms = [
    ['{"cookie":"sid=JC1"}', "JC1"],
    ['{"set-cookie":"a=JC2; Path=/"}', "JC2"],
    ['{"password":"JP"}', "JP"],
    ['{"access_token":"JA"}', "JA"],
    ['{"x-access-token":"JT"}', "JT"],
    ['{"token":"JTOK"}', "JTOK"],
    ['{"api_key": "AK123"}', "AK123"],
    ['{"apikey":"AK124","passwd":"PW9","secret":"SE9","private_key":"PK9"}', "AK124|PW9|SE9|PK9"],
    ["{'token': 'SQ1'}", "SQ1"],
    ['{"Authorization":"Bearer JB1"}', "JB1"],
    ['{"headers":{"cookie":"sid=NEST1","x":1},"ok":true}', "NEST1"],
    ['{"password":"a\\"b-ESC1"}', "ESC1"],
    ['"{\\"token\\":\\"EJ1\\"}"', "EJ1"],
    ["GET /x?token=Q1&api_key=Q2&y=1", "Q1|Q2"],
    ["https://h/p?access_token=Q3", "Q3"],
  ];
  for (const [input, leak] of forms) {
    const out = redacted(input);
    assert.ok(!new RegExp(leak).test(out), `leaked ${leak}: ${input} -> ${out}`);
    assert.ok(out.includes("[redacted]"), out);
  }
  assert.equal(redacted('{"token":"T1","keep":"yes"}'), '{"token":"[redacted]","keep":"yes"}');
  assert.ok(redacted("GET /x?token=Q1&y=1").endsWith("&y=1"), "the rest of the query stays");
});

test("redactLog: any /home/<name> and /Users/<name> path is masked, not only the given home", () => {
  const u = ["", "Users", "someone"].join("/");
  const h = ["", "home", "ci-user"].join("/");
  const out = redactLog(`open ${u}/a/b and ${h}/c`, undefined);
  assert.equal(out, "open ~/a/b and ~/c");
});

test("redactLog: array and flat-object values, URL credentials, auth/key/session/credentials/AWS keys and a PEM block", () => {
  const pem = `${["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ")}\nMIIBOGUS1\nMIIBOGUS2\n${["-----END", "RSA PRIVATE KEY-----"].join(" ")}`;
  const forms = [
    ['{"password":["AR1","AR2"]}', "AR1|AR2"],
    ['{"token":{"v":"OB1"}}', "OB1"],
    ["fetch https://user1:URLPASS1@host.example/x failed", "URLPASS1"],
    ["auth=AU1 key=KY1 session=SS1 sessionid=SS2 credentials=CR1", "AU1|KY1|SS1|SS2|CR1"],
    ['{"credentials":"CR2","session_id":"SS3"}', "CR2|SS3"],
    ["AWS_SECRET_ACCESS_KEY=AWS1 AWS_ACCESS_KEY_ID=x", "AWS1"],
    [`before\n${pem}\nafter`, "MIIBOGUS"],
    ["Proxy-Authorization: ProxyVal1", "ProxyVal1"],
  ];
  for (const [input, leak] of forms) {
    const out = redacted(input);
    assert.ok(!new RegExp(leak).test(out), `leaked ${leak}: ${input} -> ${out}`);
    assert.ok(out.includes("[redacted"), out);
  }
  const out = redacted(`before\n${pem}\nafter`);
  assert.ok(out.startsWith("before\n") && out.endsWith("\nafter"), "text around the PEM block stays");
  assert.equal(redacted("monkey business and keyboard"), "monkey business and keyboard");
});

test("redactLog: every GitHub token shape is removed", () => {
  for (const p of ["ghp_", "gho_", "ghs_", "ghu_", "ghr_", "github_pat_"]) {
    const t = `${p}${"A1b2".repeat(6)}`;
    const out = redacted(`x ${t} y`);
    assert.equal(out, "x [redacted] y");
  }
});

test("redactLog: linear time on adversarial input (100 KB of repeated shapes)", () => {
  const unit = [
    "-",
    "_",
    "a",
    " ",
    '"',
    ":",
    "token",
    '"token":',
    '"token":\\"',
    "'",
    "[",
    "{",
    "://a:",
    ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
  ];
  const inputs = unit.map((u) => u.repeat(Math.ceil(100_000 / u.length)));
  inputs.push(
    `${"-".repeat(100_000)}token:`,
    `${"_".repeat(100_000)}token:`,
    '"token":"a'.repeat(10_000),
    "token=".repeat(16_000),
  );
  for (const input of inputs) {
    const t0 = performance.now();
    redactLog(input, home);
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${ms.toFixed(0)} ms on ${JSON.stringify(input.slice(0, 20))}`);
  }
});

test("redactLog: the key-name prefix is bounded (structural guard against a quadratic scan)", () => {
  assert.match(redactLog(`${"x".repeat(30)}token=LONGPREFIX1`, undefined), /\[redacted\]/);
  assert.ok(!redactLog(`${"-".repeat(50_000)}token=DEEP1`, undefined).includes("DEEP1"));
});
