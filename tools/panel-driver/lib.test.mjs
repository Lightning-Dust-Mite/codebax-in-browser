import assert from "node:assert/strict";
import test from "node:test";
import {
  blobUrl,
  checkedDelayMs,
  classifyNavigation,
  cpToUtf16,
  isSymbolsPanel,
  locateToken,
  MAX_CONSECUTIVE_FAILURES,
  nextDelayMs,
  nextFailureStreak,
  parseSite,
  planQueries,
  withinBudget,
} from "./lib.mjs";

const SHA = "c3364059663df1ddce32799d6b1922af89a345f6";
const doc = {
  symbols: [
    {
      packet_id: "bbb",
      repo: "o/r",
      sha: SHA,
      def: { file: "src/a.py", line: 3, col_cp: 4, token: "foo" },
      labels: {
        "src/b.py:9:2": "target",
        "src/a.py:5:0": "optional",
        "src/a.py:7:1": "target",
        "x:y/c.py:2:0": "target",
        "src/d.py:1:1": "target",
      },
    },
    { packet_id: "aaa", repo: "o/r", sha: SHA, def: { file: "z.py", line: 1, col_cp: 0, token: "q" }, labels: {} },
  ],
};

test("blobUrl pins the sha and encodes the path", () => {
  assert.equal(blobUrl("o/r", SHA, "src/a b.py", 7), `https://github.com/o/r/blob/${SHA}/src/a%20b.py#L7`);
});
test("blobUrl refuses a branch name or a bad repo", () => {
  assert.throws(() => blobUrl("o/r", "main", "a.py", 1));
  assert.throws(() => blobUrl("o/r/../x", SHA, "a.py", 1));
});
test("parseSite keeps colons inside the file part", () => {
  assert.deepEqual(parseSite("x:y/c.py:2:0"), { file: "x:y/c.py", line: 2, col_cp: 0 });
  assert.throws(() => parseSite("nope"));
});
test("planQueries is deterministic, sorted, and queries only target sites", () => {
  const q = planQueries(doc, { limit: 2, usesPerPacket: 2 });
  assert.deepEqual(
    q.map((x) => x.id),
    ["aaa#refs", "bbb#refs", "bbb#def:src/a.py:7:1", "bbb#def:src/b.py:9:2"],
  );
  assert.equal(q[1].kind, "refs");
  assert.equal(q[2].token, "foo");
  assert.equal(planQueries(doc, { limit: 1 }).length, 1);
});
test("planQueries rejects a document without symbols", () => {
  assert.throws(() => planQueries({}, { limit: 1 }));
});
test("cpToUtf16 counts astral characters as one code point", () => {
  assert.equal(cpToUtf16("a😀b", 2), 3);
  assert.equal(cpToUtf16("ab", 2), 2);
  assert.equal(cpToUtf16("ab", 3), null);
});
test("locateToken verifies the token at the labelled column", () => {
  assert.deepEqual(locateToken("    foo(1)", 4, "foo"), { offset: 4 });
  assert.deepEqual(locateToken('s = "😀" + foo', 10, "foo"), { offset: 11 });
  assert.equal(locateToken("    foo(1)", 5, "foo").error, "token-mismatch");
  assert.equal(locateToken("xfoo", 1, "foo").error, "token-mismatch");
  assert.equal(locateToken("foo", 9, "foo").error, "column-out-of-range");
});
test("classifyNavigation", () => {
  assert.equal(classifyNavigation(200, "fine"), "ok");
  assert.equal(classifyNavigation(429, ""), "rate-limited");
  assert.equal(classifyNavigation(200, "Whoa there! Too many requests"), "rate-limited");
  assert.equal(classifyNavigation(403, ""), "blocked");
  assert.equal(classifyNavigation(404, ""), "not-found");
  assert.equal(classifyNavigation(0, "stale page"), "no-document-response");
  assert.equal(classifyNavigation(502, ""), "server-error");
});
test("isSymbolsPanel", () => {
  assert.equal(isSymbolsPanel("All symbols\nclass\nA"), true);
  assert.equal(isSymbolsPanel("NO PANEL"), false);
  assert.equal(isSymbolsPanel(undefined), false);
});
test("pacing and budget", () => {
  assert.equal(nextDelayMs(3000, 0), 3000);
  for (let i = 0; i < 5000; i++) {
    const d = nextDelayMs(3000, i);
    assert.ok(d >= 3000 && d < 4000);
  }
  assert.equal(withinBudget({ done: 1, maxQueries: 2, startedMs: 0, nowMs: 10, deadlineMs: 100 }), true);
  assert.equal(withinBudget({ done: 2, maxQueries: 2, startedMs: 0, nowMs: 10, deadlineMs: 100 }), false);
  assert.equal(withinBudget({ done: 0, maxQueries: 2, startedMs: 0, nowMs: 100, deadlineMs: 100 }), false);
});

test("checkedDelayMs enforces the 3000 ms floor", () => {
  assert.equal(checkedDelayMs(3000), 3000);
  assert.throws(() => checkedDelayMs(2999));
  assert.throws(() => checkedDelayMs(0));
  assert.throws(() => checkedDelayMs(Number.NaN));
});
test("nextFailureStreak counts consecutive navigation failures and resets on anything else", () => {
  let s = 0;
  for (const st of ["error", "not-found", "server-error", "no-document-response"]) s = nextFailureStreak(s, st);
  assert.equal(s, 4);
  assert.ok(s < MAX_CONSECUTIVE_FAILURES);
  assert.equal(nextFailureStreak(s, "panel"), 0);
  assert.equal(nextFailureStreak(s, "token-mismatch"), 0);
  assert.equal(nextFailureStreak(4, "error"), MAX_CONSECUTIVE_FAILURES);
});
