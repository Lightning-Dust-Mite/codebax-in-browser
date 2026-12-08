import assert from "node:assert/strict";
import { test } from "node:test";
import { apiKind, derivePhases, medianOf } from "./phaseTimeline.mjs";

test("apiKind names the four calls of a SHA route and nothing else", () => {
  assert.equal(apiKind("/repos/sindresorhus/ky"), "repoId");
  assert.equal(apiKind("/repositories/311385786/git/matching-refs/heads/3541888"), "heads");
  assert.equal(apiKind("/repositories/311385786/git/matching-refs/tags/3541888"), "tags");
  assert.equal(apiKind("/repositories/311385786/git/commits/3541888878c4d303a8bc2ad61815f4e048f55a5d"), "commit");
  assert.equal(apiKind("/repos/a/b/contents/x"), "other");
  assert.equal(apiKind("/"), "other");
});

const marks = [
  { k: "pointerover", t: 1000, trusted: false },
  { k: "pointerover", t: 1010, trusted: true },
  { k: "click-listener-registered", t: 1030 },
  { k: "send", t: 1032 },
  { k: "reply", t: 1300 },
  { k: "pointerdown", t: 1400, trusted: true },
  { k: "click", t: 1405, trusted: true },
  { k: "click-bubble", t: 1406, trusted: true, prevented: true },
  { k: "ui-mounted", t: 1412 },
  { k: "ui-two-frames", t: 1446 },
];
const api = [
  { kind: "heads", arrive: 1100, end: 1140 },
  { kind: "repoId", arrive: 1050, end: 1090 },
  { kind: "commit", arrive: 1190, end: 1230 },
  { kind: "tags", arrive: 1145, end: 1185 },
  { kind: "page", arrive: 1450, end: 1455 },
];

test("derivePhases subtracts marks, orders calls by arrival and ignores untrusted events", () => {
  const r = derivePhases({
    marks,
    api,
    worker: [
      { t: 1035, status: "starting" },
      { t: 1049, status: "running" },
    ],
  });
  assert.equal(r.intentToBootMs, 20);
  assert.equal(r.bootToSendMs, 2);
  assert.equal(r.sendToFirstApiMs, 18);
  assert.deepEqual(
    r.apiCalls.map((c) => c.kind),
    ["repoId", "heads", "tags", "commit"],
  );
  assert.equal(r.apiCallCount, 4);
  assert.equal(r.apiSpanMs, 180);
  assert.equal(r.lastApiEndToReplyMs, 70);
  assert.equal(r.intentToReplyMs, 290);
  assert.equal(r.workerStartMs, 14);
  assert.equal(r.repoIdWithGapMs, 58); // 18 ms gap after send + 40 ms call
  assert.equal(r.repoIdShareOfIntentToReply, 0.2);
  assert.equal(r.pressToHandledMs, 6);
  assert.equal(r.pressToUiMountedMs, 12);
  assert.equal(r.pressToUiTwoFramesMs, 46);
});

test("a missing observation is null, never zero", () => {
  const r = derivePhases({ marks: [], api: [], worker: [] });
  assert.equal(r.intentToReplyMs, null);
  assert.equal(r.workerStartMs, null);
  assert.equal(r.workerStartObserved, false);
  assert.equal(r.repoIdShareOfIntentToReply, null);
  assert.equal(r.apiSpanMs, null);
  assert.equal(r.pressToUiTwoFramesMs, null);
});

test("medianOf skips nulls and uses nearest rank", () => {
  assert.equal(medianOf([null, 3, 1, 2]), 2);
  assert.equal(medianOf([4, 1, 2, 3]), 2);
  assert.equal(medianOf([]), null);
  assert.equal(medianOf([null]), null);
});
