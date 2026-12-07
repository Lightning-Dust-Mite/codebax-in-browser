import assert from "node:assert/strict";
import { test } from "node:test";
import { FILES, IDENTITY, locate, PARTIAL_FILES, PARTIAL_IDENTITY } from "./fixture.mjs";
import { judgePartialClickText, judgePartialStore, unexpectedPartialRequests } from "./partialFixture.mjs";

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
  assert.equal(PARTIAL_FILES["src/main.ts"], FILES["src/main.ts"]);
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

test("judgePartialClickText wants the unavailable message and neither a miss nor an offer", () => {
  assert.equal(judgePartialClickText("Go to definition is unavailable. Dismiss").ok, true);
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
