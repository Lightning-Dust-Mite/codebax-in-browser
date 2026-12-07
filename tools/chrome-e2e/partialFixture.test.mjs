import assert from "node:assert/strict";
import { test } from "node:test";
import { FILES, IDENTITY, locate, PARTIAL_FILES, PARTIAL_IDENTITY } from "./fixture.mjs";
import {
  judgePartialClickText,
  judgePartialStore,
  judgeTierALabel,
  judgeTierARaw,
  summarizeTimes,
  unexpectedPartialRequests,
} from "./partialFixture.mjs";

const good = {
  reply: { status: "partial", reasons: ["index-partial"], indexed: 2, skipped: 0, cached: true },
  allEntries: [{ completeness: "complete" }, { completeness: "partial" }],
  defaultEntries: [{ completeness: "complete" }],
  defaultRead: "missing",
  partialRead: "partial",
  rawPartialManifests: [
    {
      state: "partial",
      keys: ["bytes", "completeness", "createdAt", "id", "key", "lastUsed", "repoId", "serving", "shardCount", "state"],
      serving: 1,
      carriesReasonText: false,
    },
  ],
};

test("the partial fixture differs from the plain one only by its commit and its extends of a package", () => {
  assert.notEqual(PARTIAL_IDENTITY.sha, IDENTITY.sha);
  assert.equal(PARTIAL_IDENTITY.repoId, IDENTITY.repoId);
  assert.match(PARTIAL_FILES["tsconfig.json"], /"extends": "@scope\/[^"]+"/);
  assert.equal(PARTIAL_FILES["src/main.ts"], FILES["src/main.ts"].replace('"./util"', '"./util.js"')); // Tier A: an explicit .js specifier
  assert.equal(locate("src/main.ts", 4, "add"), 4 + 2); // positions of the plain fixture hold for the partial one
});

test("judgePartialStore accepts the expected state and names every violated expectation", () => {
  assert.deepEqual(judgePartialStore(good), { ok: true, reasons: [] });
  assert.equal(judgePartialStore({ ...good, reply: { ...good.reply, status: "complete" } }).ok, false);
  assert.equal(judgePartialStore({ ...good, reply: { ...good.reply, cached: false } }).ok, false);
  assert.equal(judgePartialStore({ ...good, defaultEntries: good.allEntries }).ok, false);
  assert.equal(judgePartialStore({ ...good, defaultRead: "ok" }).ok, false);
  assert.equal(judgePartialStore({ ...good, partialRead: "missing" }).ok, false);
  assert.equal(judgePartialStore({ ...good, allEntries: [{ completeness: "partial" }] }).ok, false);
  assert.equal(judgePartialStore(undefined).ok, false);
  const raw = good.rawPartialManifests[0];
  assert.equal(judgePartialStore({ ...good, rawPartialManifests: [{ ...raw, state: "complete" }] }).ok, false);
  assert.equal(
    judgePartialStore({ ...good, rawPartialManifests: [{ ...raw, keys: [...raw.keys, "reasons"] }] }).ok,
    false,
  );
  assert.equal(judgePartialStore({ ...good, rawPartialManifests: [{ ...raw, carriesReasonText: true }] }).ok, false);
  // The serving tag is the only extra field, and only as the number 1 (positive control: the Tier A fixture must be stored tagged).
  for (const serving of [undefined, 0, 2, "1", true, null])
    assert.equal(judgePartialStore({ ...good, rawPartialManifests: [{ ...raw, serving }] }).ok, false);
  const untagged = { ...raw, serving: undefined, keys: raw.keys.filter((k) => k !== "serving") };
  assert.equal(judgePartialStore({ ...good, rawPartialManifests: [untagged] }).ok, false);
  assert.equal(judgePartialStore({ ...good, rawPartialManifests: [] }).ok, false);
});

test("judgePartialClickText wants the partial-index message and neither a miss, the generic message nor an offer", () => {
  assert.equal(judgePartialClickText("Not found in this version's partial index. Dismiss").ok, true);
  assert.equal(judgePartialClickText("Go to definition is unavailable. Dismiss").ok, false);
  assert.equal(judgePartialClickText("No definition found.").ok, false);
  assert.equal(judgePartialClickText("This version is not indexed. Index this version").ok, false);
  assert.equal(judgePartialClickText("").ok, false);
});

test("unexpectedPartialRequests flags unanswered requests and archive downloads only", () => {
  const log = [
    { url: "https://api.github.com/repos/o/r", answered: true },
    { url: "https://codeload.github.com/o/r/tar.gz/abc", answered: true },
    { url: "https://api.github.com/other", answered: false },
  ];
  assert.equal(unexpectedPartialRequests(log, 0).length, 2);
  assert.equal(unexpectedPartialRequests(log, 1).length, 2);
  assert.equal(unexpectedPartialRequests(log, 3).length, 0);
});

test("judgePartialStore wants the serving tag on the Tier A fixture", () => {
  const raw = good.rawPartialManifests[0];
  assert.equal(judgePartialStore({ ...good, rawPartialManifests: [{ ...raw, serving: undefined }] }).ok, false);
  assert.equal(judgePartialStore({ ...good, rawPartialManifests: [{ ...raw, serving: 2 }] }).ok, false);
});

test("judgeTierALabel wants the label with its file and line, Open and Dismiss, and no claim of a complete answer", () => {
  const at = { path: "src/util.ts", line: 1 };
  assert.equal(judgeTierALabel("Partial index: definition at src/util.ts, line 1.OpenDismiss", at).ok, true);
  assert.equal(judgeTierALabel("Partial index: definition at src/util.ts, line 2.OpenDismiss", at).ok, false);
  assert.equal(judgeTierALabel("Partial index: definition at src/util.ts, line 1.Dismiss", at).ok, false);
  assert.equal(judgeTierALabel("Partial index: definition at src/util.ts, line 1.Open", at).ok, false);
  assert.equal(judgeTierALabel("No definition found. Dismiss Open", at).ok, false);
  assert.equal(judgeTierALabel("Not found in this version's partial index.Dismiss", at).ok, false);
  assert.equal(judgeTierALabel("", at).ok, false);
});

test("judgeTierARaw wants a `partial` reply with exactly the indexed keys, the displayed identity and no external occurrence", () => {
  const id = { sha: PARTIAL_IDENTITY.sha, path: "src/main.ts" };
  const reply = { ok: true, status: "partial", sha: id.sha, path: id.path, size: 9, data: "AAAA" };
  const shard = { occurrences: [{ kind: "definition" }, { kind: "abstain" }] };
  assert.equal(judgeTierARaw(JSON.stringify(reply), id, 9, shard).ok, true);
  assert.equal(judgeTierARaw(JSON.stringify({ ...reply, status: "incomplete" }), id, 9, shard).ok, false);
  assert.equal(judgeTierARaw(JSON.stringify({ ...reply, extra: 1 }), id, 9, shard).ok, false);
  assert.equal(judgeTierARaw(JSON.stringify({ ...reply, sha: "b".repeat(40) }), id, 9, shard).ok, false);
  assert.equal(judgeTierARaw(JSON.stringify(reply), id, 8, shard).ok, false);
  assert.equal(judgeTierARaw(JSON.stringify(reply), id, 9, { occurrences: [{ kind: "external" }] }).ok, false);
  assert.equal(judgeTierARaw(JSON.stringify(reply), id, 9, null).ok, false);
  assert.equal(judgeTierARaw("not json", id, 9, shard).ok, false);
});

test("summarizeTimes reports runs, min, median and max", () => {
  assert.deepEqual(summarizeTimes([5, 1, 3]), { runs: 3, min: 1, median: 3, max: 5 });
  assert.deepEqual(summarizeTimes([]), { runs: 0 });
});
