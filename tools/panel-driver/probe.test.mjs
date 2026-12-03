import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { planQueries } from "./lib.mjs";

const doc = JSON.parse(
  fs.readFileSync(new URL("../../corpus/probe/labels-token-classes.json", import.meta.url), "utf8"),
);

test("token-class probe plans exactly 8 queries over 6 token classes in one pinned repo", () => {
  const plan = planQueries(doc, { limit: 6, usesPerPacket: 3 });
  assert.equal(plan.length, 8);
  assert.deepEqual(
    plan.map((q) => q.kind),
    ["refs", "refs", "refs", "refs", "refs", "def", "refs", "def"],
  );
  assert.equal(new Set(doc.symbols.map((s) => s.repo)).size, 1);
  assert.equal(new Set(doc.symbols.map((s) => s.sha)).size, 1);
  assert.match(doc.symbols[0].sha, /^[0-9a-f]{40}$/);
  assert.equal(new Set(doc.symbols.map((s) => s.token_class)).size, 6);
});

test("probe positions are the coordinates hand-verified against the pinned source (base.py, _utilities.py)", () => {
  const plan = planQueries(doc, { limit: 6, usesPerPacket: 3 });
  assert.deepEqual(
    plan.map((q) => `${q.token}@${q.line}:${q.col_cp}`),
    [
      "ANY_ID@21:0",
      "NamedSignal@464:6",
      "connect@91:8",
      "make_id@42:4",
      "receiver_id@107:8",
      "receiver_id@117:39",
      "receiver@91:22",
      "receiver@107:30",
    ],
  );
});

test("mitmproxy follow-up probe plans 3 refs queries, all in the file of the failed heldout packet", () => {
  const follow = JSON.parse(
    fs.readFileSync(new URL("../../corpus/probe/labels-mitmproxy-ca.json", import.meta.url), "utf8"),
  );
  const plan = planQueries(follow, { limit: 3, usesPerPacket: 3 });
  assert.deepEqual(
    plan.map((q) => `${q.kind}:${q.token}@${q.line}:${q.col_cp}`),
    ["refs:ca@77:8", "refs:cert@70:8", "refs:tmp_path@69:37"],
  );
});
