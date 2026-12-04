// Unit tests of the pure Python-verification helpers and of the fixture's literal positions.
// Run with: node --test tools/chrome-e2e/pyLib.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { locate, PY_EXPECTED_DEFINITIONS, PY_EXPECTED_REFERENCES, PY_FILES, PY_SOURCE_PATHS } from "./pyFixture.mjs";
import {
  ackVerdict,
  countWorkerConstructions,
  evaluateAllStringGap,
  evaluateDefinitions,
  evaluateExternal,
  evaluateReferences,
  foreignConstructions,
  growthTable,
} from "./pyLib.mjs";

// A shard of the shape lib.mjs decodes, built from a compact description: [line, start, end, kind, targetPath, targetLine, targetStart].
function shard(file, rows) {
  return {
    file,
    paths: [file],
    occurrences: rows.map(([line, start, end, kind, path, tline, tstart]) => ({
      line,
      start,
      end,
      kind,
      target: kind === "definition" ? { path, line: tline, start: tstart } : null,
    })),
  };
}

// The result a correct analyzer must give, written down by hand from the fixture text (independent of locate()).
function correctShards() {
  const def = (line, start, end, path, tline, tstart) => [line, start, end, "definition", path, tline, tstart];
  return [
    shard("app.py", [
      [1, 7, 9, "external"],
      def(2, 16, 22, "pkg/core.py", 1, 6),
      def(2, 24, 30, "pkg/core.py", 9, 4),
      def(3, 21, 27, "pkg/core.py", 1, 6),
      def(3, 31, 33, "pkg/core.py", 1, 6),
      def(5, 4, 10, "pkg/core.py", 1, 6),
      def(6, 6, 9, "pkg/core.py", 5, 8),
      def(7, 4, 10, "pkg/core.py", 9, 4),
      def(8, 4, 6, "pkg/core.py", 1, 6),
    ]),
    shard("pkg/__init__.py", [
      [1, 0, 7, "abstain"],
      def(2, 18, 24, "pkg/core.py", 1, 6),
      def(2, 26, 32, "pkg/core.py", 9, 4),
    ]),
    shard("pkg/core.py", [
      def(1, 6, 12, "pkg/core.py", 1, 6), // the declaration as an occurrence of itself
      def(9, 16, 22, "pkg/core.py", 1, 6),
      def(10, 11, 17, "pkg/core.py", 1, 6),
    ]),
  ];
}

test("the fixture's expected sites sit at the literal columns read from the text", () => {
  assert.equal(locate("app.py", 2, "Widget"), 16);
  assert.equal(locate("app.py", 2, "helper"), 24);
  assert.equal(locate("app.py", 3, "Widget"), 21);
  assert.equal(locate("app.py", 3, "W2"), 31);
  assert.equal(locate("app.py", 5, "Widget"), 4);
  assert.equal(locate("app.py", 6, "run"), 6);
  assert.equal(locate("app.py", 8, "W2"), 4);
  assert.equal(locate("pkg/__init__.py", 2, "Widget"), 18);
  assert.equal(locate("pkg/core.py", 1, "Widget"), 6);
  assert.equal(locate("pkg/core.py", 5, "run"), 8);
  assert.equal(locate("pkg/core.py", 9, "helper"), 4);
  assert.equal(locate("pkg/core.py", 9, "Widget"), 16);
  assert.equal(locate("pkg/core.py", 10, "Widget"), 11);
  assert.throws(() => locate("app.py", 5, "NoSuchToken"));
  assert.throws(() => locate("app.py", 99, "Widget"));
});

test("every expectation names a token that exists, and the constructor never targets __init__", () => {
  for (const e of PY_EXPECTED_DEFINITIONS) {
    assert.doesNotThrow(() => locate(e.from.file, e.from.line, e.from.token, e.from.nth));
    assert.doesNotThrow(() => locate(e.to.file, e.to.line, e.to.token, e.to.nth));
    assert.notEqual(
      `${e.to.file}:${e.to.line}`,
      "pkg/core.py:2",
      "a constructor call must resolve to the class, not __init__",
    );
  }
  assert.equal(PY_FILES["pkg/core.py"].split("\n")[1], "    def __init__(self) -> None:");
  assert.deepEqual(PY_SOURCE_PATHS, ["pkg/__init__.py", "pkg/core.py", "app.py"]);
});

test("a correct result passes definitions, externals, references and the gap check", () => {
  const shards = correctShards();
  assert.ok(
    evaluateDefinitions(shards).every((r) => r.ok),
    JSON.stringify(evaluateDefinitions(shards)),
  );
  assert.ok(evaluateExternal(shards).every((r) => r.ok));
  const refs = evaluateReferences(shards);
  assert.ok(refs.ok, JSON.stringify(refs));
  assert.equal(refs.declarationSelf, true);
  assert.equal(refs.definition, "pkg/core.py:1:6");
  assert.equal(PY_EXPECTED_REFERENCES.sites.length, refs.actual.length);
  assert.equal(evaluateAllStringGap(shards).ok, true);
});

test("a missing, shifted or wrong-kind definition fails", () => {
  const shards = correctShards();
  const app = shards[0];
  app.occurrences[5].target.line = 2; // the constructor call resolved to __init__
  assert.equal(evaluateDefinitions(shards).filter((r) => !r.ok).length, 1);
  app.occurrences.splice(6, 1); // `run` has no occurrence
  const failed = evaluateDefinitions(shards).filter((r) => !r.ok);
  assert.ok(failed.some((r) => r.actual === "no occurrence"));
  app.occurrences[0].kind = "abstain";
  assert.equal(evaluateExternal(shards)[0].ok, false);
});

test("the reference set is exact: a missing site, an extra site or a foreign target fails; the declaration itself is tolerated either way", () => {
  const without = correctShards();
  without[2].occurrences.shift(); // no self occurrence
  const r1 = evaluateReferences(without);
  assert.equal(r1.ok, true);
  assert.equal(r1.declarationSelf, false);

  const missing = correctShards();
  missing[0].occurrences.splice(4, 1);
  assert.equal(evaluateReferences(missing).ok, false);

  const extra = correctShards();
  extra[0].occurrences.push({
    line: 9,
    start: 0,
    end: 1,
    kind: "definition",
    target: { path: "pkg/core.py", line: 1, start: 6 },
  });
  assert.equal(evaluateReferences(extra).ok, false);

  const shadow = correctShards();
  shadow[0].occurrences[5].target = { path: "pkg/core.py", line: 5, start: 4 }; // would be a different symbol
  assert.equal(evaluateReferences(shadow).ok, false);
});

test("the __all__ gap check flags an occurrence inside the list and ignores the name itself", () => {
  const shards = correctShards();
  assert.equal(evaluateAllStringGap(shards).ok, true);
  shards[1].occurrences.push({
    line: 1,
    start: 11,
    end: 17,
    kind: "definition",
    target: { path: "pkg/core.py", line: 1, start: 6 },
  });
  const r = evaluateAllStringGap(shards);
  assert.equal(r.ok, false);
  assert.deepEqual(r.inside, [{ start: 11, end: 17, kind: "definition" }]);
  assert.equal(evaluateAllStringGap([]).ok, false);
});

test("worker constructions are counted by distinct target id, from the offscreen parent only", () => {
  const url = "chrome-extension://abc/pyWorker.js";
  const log = [
    { type: "worker", url, parentSessionId: "off", targetId: "w1" },
    { type: "worker", url, parentSessionId: "off", targetId: "w1" }, // a re-attach of the same target is not a second construction
    { type: "worker", url: "chrome-extension://abc/other.js", parentSessionId: "off", targetId: "w9" },
    { type: "worker", url, parentSessionId: "sw", targetId: "w2" },
    { type: "page", url, parentSessionId: "off", targetId: "p1" },
  ];
  assert.deepEqual(countWorkerConstructions(log, { scriptUrl: url, parentSessionId: "off" }), {
    count: 1,
    targetIds: ["w1"],
  });
  assert.equal(foreignConstructions(log, { scriptUrl: url, parentSessionId: "off" }).length, 1);
  assert.equal(countWorkerConstructions(log, { scriptUrl: url, parentSessionId: "off", since: 2 }).count, 0);
  log.push({ type: "worker", url, parentSessionId: "off", targetId: "w3" });
  assert.equal(countWorkerConstructions(log, { scriptUrl: url, parentSessionId: "off" }).count, 2);
});

test("the cancel-ack verdict needs both an ack and a time inside the 250 ms budget", () => {
  assert.equal(ackVerdict({ outcome: "acked", ackMs: 12 }), "WITHIN_BUDGET");
  assert.equal(ackVerdict({ outcome: "acked", ackMs: 250 }), "WITHIN_BUDGET");
  assert.equal(ackVerdict({ outcome: "acked", ackMs: 251 }), "OVER_BUDGET_THOUGH_CLIENT_ACKED");
  assert.equal(ackVerdict({ outcome: "ack-timeout", ackMs: null }), "NO_ACK_SEEN");
  assert.equal(ackVerdict({ outcome: "ack-timeout", ackMs: 900 }), "OVER_BUDGET");
  assert.equal(ackVerdict({ outcome: "ack-timeout", ackMs: 100 }), "ACK_SEEN_BUT_CLIENT_SAID_TIMEOUT");
  assert.equal(ackVerdict({ outcome: "not-running", ackMs: null }), "NOT_RUNNING_AT_CANCEL");
  assert.equal(ackVerdict({ outcome: "acked", ackMs: null }), "ACKED_NO_TIMESTAMP");
});

test("heap growth is a table of deltas with no verdict", () => {
  const t = growthTable([
    { label: "after-1", usedBytes: 100 },
    { label: "after-2", usedBytes: 160 },
    { label: "after-3", usedBytes: null },
  ]);
  assert.deepEqual(
    t.rows.map((r) => r.deltaFromPrevious),
    [null, 60, null],
  );
  assert.equal(t.totalDelta, null);
  assert.equal(
    growthTable([
      { label: "a", usedBytes: 5 },
      { label: "b", usedBytes: 9 },
    ]).totalDelta,
    4,
  );
});

test("the busy-cancel filler is deterministic, unique and made of safe python paths", async () => {
  const { pyBusyFiles } = await import("./pyFixture.mjs");
  const a = pyBusyFiles(5);
  assert.deepEqual(a, pyBusyFiles(5));
  assert.equal(Object.keys(a).length, 6);
  assert.ok(Object.keys(a).every((p) => /^busy\/[\w]+\.py$/.test(p)));
  assert.match(a["busy/mod1.py"], /from busy\.mod0 import make0/);
  assert.equal(Object.keys(pyBusyFiles()).length, 251);
});
