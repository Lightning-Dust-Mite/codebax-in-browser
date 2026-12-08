// The Python journey fixture of the hosted harness (CIB-103): pages, tarballs, the gesture token and the structural job-end rule. No browser.
import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { IDENTITY } from "./fixture.mjs";
import { PY_CANCEL_IDENTITY, PY_FILES, PY_IDENTITY, PY_RESPAWN_IDENTITY } from "./pyFixture.mjs";
import {
  isTerminalJobCard,
  PY_CLICK,
  PY_FLOWS,
  PY_JOURNEY_SHAS,
  pyJourneyFixture,
  pyTarballHolds,
} from "./pyJourney.mjs";

test("the journey commits are fresh: none is a commit the Python phase or the TypeScript flows already index", () => {
  assert.deepEqual([...PY_JOURNEY_SHAS], ["8".repeat(40), "9".repeat(40)]);
  const taken = [
    PY_IDENTITY.sha,
    PY_CANCEL_IDENTITY.sha,
    PY_RESPAWN_IDENTITY.sha,
    IDENTITY.sha,
    ..."567".split("").map((d) => d.repeat(40)),
  ];
  for (const sha of PY_JOURNEY_SHAS) assert.ok(!taken.includes(sha), sha);
  assert.deepEqual(
    PY_FLOWS.map((f) => [f.key, f.sha, f.idle, f.finished]),
    [
      ["py1", "8".repeat(40), "button", "button"],
      ["py2", "9".repeat(40), "escape", "escape"],
    ],
  );
});

test("every Python file is served as a blob page at both commits; the start page is app.py", () => {
  const fx = pyJourneyFixture();
  assert.equal(fx.pages.size, 6);
  for (const sha of PY_JOURNEY_SHAS) {
    assert.equal(fx.startUrls[sha], `https://github.com/fixture-owner/fixture-repo/blob/${sha}/app.py`);
    for (const p of ["app.py", "pkg/__init__.py", "pkg/core.py"])
      assert.ok(fx.pages.has(`https://github.com/fixture-owner/fixture-repo/blob/${sha}/${p}`), p);
  }
  assert.ok(!fx.pages.has(`https://github.com/fixture-owner/fixture-repo/blob/${PY_JOURNEY_SHAS[0]}/notes.txt`));
});

test("each tarball is a codeload archive of the Python fixture under <repo>-<sha>/", () => {
  const fx = pyJourneyFixture();
  assert.deepEqual(
    [...fx.tarballs.keys()],
    PY_JOURNEY_SHAS.map((sha) => `https://codeload.github.com/fixture-owner/fixture-repo/tar.gz/${sha}`),
  );
  const tar = gunzipSync(
    fx.tarballs.get(`https://codeload.github.com/fixture-owner/fixture-repo/tar.gz/${PY_JOURNEY_SHAS[1]}`),
  );
  const names = [];
  for (let off = 0; off + 512 <= tar.length; ) {
    const name = tar
      .subarray(off, off + 100)
      .toString("utf8")
      .replace(/\0.*$/s, "");
    if (name === "") break;
    const size = Number.parseInt(tar.subarray(off + 124, off + 136).toString("ascii"), 8);
    names.push(name);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  const root = `fixture-repo-${PY_JOURNEY_SHAS[1]}`;
  assert.deepEqual(names, [`${root}/`, ...Object.keys(PY_FILES).map((p) => `${root}/${p}`)]);
});

test("the gesture token is `helper` in `y = helper()` (app.py line 7)", () => {
  assert.deepEqual({ ...PY_CLICK }, { file: "app.py", line: 7, token: "helper" });
  assert.equal(PY_FILES["app.py"].split("\n")[6], "y = helper()");
  assert.equal(PY_FILES["pkg/core.py"].split("\n")[8], "def helper() -> Widget:");
});

test("one tarball hold per journey commit", () => {
  const holds = pyTarballHolds(pyJourneyFixture().tarballs, () => 0);
  assert.equal(holds.size, 2);
});

const card = (...buttons) => ({ text: "t", buttons: buttons.map(([label, visible]) => ({ label, visible })) });
test("a terminal job card is judged by its buttons only", () => {
  assert.equal(isTerminalJobCard(card(["Dismiss", true], ["Cancel", false])), true);
  assert.equal(isTerminalJobCard(card(["Try again", true], ["Dismiss", true])), true);
  // negative controls: a running card, the idle view, the offer, a card with no visible button
  assert.equal(isTerminalJobCard(card(["Cancel", true], ["Dismiss", false])), false);
  assert.equal(isTerminalJobCard(card(["Start indexing", true], ["Dismiss", true])), false);
  assert.equal(isTerminalJobCard(card(["Index this version", true], ["Dismiss", true])), false);
  assert.equal(isTerminalJobCard(card(["Dismiss", false])), false);
});
