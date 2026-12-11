import assert from "node:assert/strict";
import { test } from "node:test";
import { createPhaseMarks, isSnapshotTarballUrl } from "./phaseMarks.mjs";

const clock = () => {
  let t = 1000;
  return { tick: (ms) => (t += ms), perfNow: () => t, epochNow: () => 1_700_000_000_000 + t };
};

test("mark stamps a rising sequence, the perf clock and the epoch clock; current is the last mark", () => {
  const c = clock();
  const m = createPhaseMarks(c);
  assert.equal(m.current(), null);
  c.tick(5);
  m.mark("downloading");
  c.tick(7);
  m.mark("extracting");
  assert.deepEqual(m.current(), { seq: 1, phase: "extracting", perfMs: 1012, epochMs: 1_700_000_001_012 });
  assert.deepEqual(
    m.list().map((x) => [x.seq, x.phase]),
    [
      [0, "downloading"],
      [1, "extracting"],
    ],
  );
  assert.deepEqual(m.counts(), { downloading: 1, extracting: 1 });
});

test("phaseAt: the phase of the last mark at or before the time; null before the first; a fire later than the due time keeps the due phase", () => {
  const c = clock();
  const m = createPhaseMarks(c);
  c.tick(10);
  m.mark("downloading"); // t 1010
  c.tick(100);
  m.mark("extracting"); // t 1110
  c.tick(100);
  m.mark("indexing"); // t 1210
  const at = (t) => m.phaseAt(1_700_000_000_000 + t);
  assert.equal(at(1009), null);
  assert.equal(at(1010), "downloading", "a mark at the same instant counts");
  assert.equal(at(1109), "downloading");
  assert.equal(at(1110), "extracting");
  assert.equal(at(1500), "indexing");
  assert.equal(m.current().phase, "indexing", "the current phase is the last mark, whatever the due time");
  for (const bad of [Number.NaN, undefined, "1100", null]) assert.equal(m.phaseAt(bad), null);
});

test("reset clears the log (a new run starts unknown) and the sequence keeps counting; list is a copy", () => {
  const c = clock();
  const m = createPhaseMarks(c);
  m.mark("downloading");
  m.reset();
  assert.equal(m.current(), null);
  assert.equal(m.phaseAt(1_700_000_009_999), null);
  assert.deepEqual(m.counts(), {});
  assert.equal(m.mark("downloading").seq, 1);
  const copy = m.list();
  copy[0].phase = "tampered";
  assert.equal(m.current().phase, "downloading");
});

test("isSnapshotTarballUrl: only the codeload tar.gz URL of a 40-hex commit, as string, URL or Request-like; nothing else", () => {
  const sha = "c0ffee00".repeat(5);
  const url = `https://codeload.github.com/cancel-load/cancel-dl/tar.gz/${sha}`;
  assert.equal(isSnapshotTarballUrl(url), true);
  assert.equal(isSnapshotTarballUrl(new URL(url)), true);
  assert.equal(isSnapshotTarballUrl({ url }), true);
  for (const no of [
    `https://api.github.com/repos/o/r/commits/${sha}`,
    `https://api.github.com/repos/o/r/tarball/${sha}`,
    `https://codeload.github.com/o/r/tar.gz/${sha.slice(1)}`,
    `https://codeload.github.com/o/r/tar.gz/${sha}/extra`,
    `http://codeload.github.com/o/r/tar.gz/${sha}`,
    `https://evil.example/codeload.github.com/o/r/tar.gz/${sha}`,
    `https://codeload.github.com/o/r/zip/${sha}`,
    "",
    null,
    undefined,
    42,
    {},
  ])
    assert.equal(isSnapshotTarballUrl(no), false, String(no));
});
