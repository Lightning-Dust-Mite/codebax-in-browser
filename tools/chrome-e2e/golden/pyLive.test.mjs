// GJ-PY-JOURNEY-001 (CIB-45): the live Python journey on a real public repository at a pinned commit. Pure judge on hand-built flows, each
// negative control breaking ONE rule; no browser. The subject literals are written from the repository text at the pinned commit.
import assert from "node:assert/strict";
import test from "node:test";
import { judgePyLive } from "./pyLive.mjs";
import { EXIT, evaluate, overall } from "./report.mjs";
import { OFFER_SENTENCE, PY_EXPECT, PY_LIVE } from "./scenarios.mjs";

const E = PY_EXPECT.g2;
const card = (text, ...shown) => ({ text, shown });
const section = {
  heading: `Repository ${E.repoId}`,
  latest: `Latest indexed: ${PY_LIVE.sha.slice(0, 7)} · python`,
  clearLabel: `Clear Repository ${E.repoId}`,
};

const good = () => ({
  error: null,
  offer: [card(OFFER_SENTENCE, "Index this version", "Dismiss")],
  jobEnded: [card("Indexing complete", "Dismiss")],
  definitionCards: [card("definition at src/tomli/_re.py, line 52", "Open", "Dismiss")],
  openUrl: E.openUrl,
  backUrl: E.startUrl,
  usages: { state: "partial", rows: ["src/tomli/_parser.py line 16", "src/tomli/_parser.py line 626"] },
  // the same-file usages row press (a scroll, no navigation) and the product Back chip it leaves behind; literals written by hand
  rowPress: {
    found: true,
    pressed: true,
    href: E.startUrl,
    reloaded: false,
    line: { rendered: true, inView: true },
    chipText: "Back to line 16",
  },
  backChip: {
    present: true,
    text: "Back to line 16",
    pressed: true,
    href: E.startUrl,
    reloaded: false,
    line: { rendered: true, inView: true },
    chipAfter: false,
  },
  dashboard: { h1: "RefWing index storage", sections: [section], empty: false },
  afterClear: { h1: "RefWing index storage", sections: [], empty: true },
});

test("the subject is pinned by a full commit sha and its literals agree with each other", () => {
  assert.match(PY_LIVE.sha, /^[0-9a-f]{40}$/);
  assert.equal(E.startUrl, `https://github.com/${PY_LIVE.repo}/blob/${PY_LIVE.sha}/${PY_LIVE.startPath}`);
  assert.equal(
    E.openUrl,
    `https://github.com/${PY_LIVE.repo}/blob/${PY_LIVE.sha}/${PY_LIVE.defPath}#L${PY_LIVE.defLine}`,
  );
});

test("a faithful journey passes", () => {
  const v = judgePyLive(good(), E);
  assert.deepEqual(v.reasons, []);
  assert.equal(v.ok, true);
});

const breaks = (name, mutate, re) =>
  test(`control: ${name} fails`, () => {
    const f = good();
    mutate(f);
    const v = judgePyLive(f, E);
    assert.equal(v.ok, false);
    assert.match(v.reasons.join("\n"), re);
  });

breaks("no offer observed", (f) => (f.offer = null), /offer/i);
breaks("job never finished", (f) => (f.jobEnded = [card("Indexing 3 of 9 files", "Cancel")]), /finish/i);
breaks(
  "definition opens another commit",
  (f) => (f.openUrl = E.openUrl.replace(PY_LIVE.sha, "0".repeat(40))),
  /definition/i,
);
breaks("definition opens another line", (f) => (f.openUrl = E.openUrl.replace("#L52", "#L53")), /definition/i);
breaks("back does not return to the start page", (f) => (f.backUrl = E.openUrl), /back/i);
breaks("usages panel not shown", (f) => (f.usages = null), /usages/i);
breaks("usages panel has no rows", (f) => (f.usages = { state: "usages", rows: [] }), /usages/i);
breaks("usages rows name no call site", (f) => (f.usages = { state: "usages", rows: ["elsewhere.py:1"] }), /usages/i);
breaks(
  "usages rows miss the call on line 626",
  (f) => (f.usages = { state: "partial", rows: ["src/tomli/_parser.py line 16"] }),
  /usages/i,
);
breaks("dashboard lacks the repository", (f) => (f.dashboard = { ...f.dashboard, sections: [] }), /dashboard/i);
breaks(
  "dashboard shows another revision",
  (f) => (f.dashboard = { ...f.dashboard, sections: [{ ...section, latest: "Latest indexed: 1234567 · python" }] }),
  /revision/i,
);
breaks(
  "dashboard shows another language",
  (f) =>
    (f.dashboard = {
      ...f.dashboard,
      sections: [{ ...section, latest: `Latest indexed: ${PY_LIVE.sha.slice(0, 7)} · typescript` }],
    }),
  /python/i,
);
breaks(
  "clear leaves the repository",
  (f) => (f.afterClear = { ...f.afterClear, sections: [section], empty: false }),
  /clear/i,
);
breaks("clear never observed", (f) => (f.afterClear = null), /clear/i);
breaks("the flow stopped with an error", (f) => (f.error = "boom"), /stopped/i);

// NOT_VERIFIED: a step the run never observed can never be PASS, but it is not a FAIL either (nothing contradicted the product).
const unverified = (name, mutate, re) =>
  test(`not verified: ${name}`, () => {
    const f = good();
    mutate(f);
    const v = judgePyLive(f, E);
    assert.equal(v.ok, false);
    assert.deepEqual(v.reasons, []);
    assert.match(v.notVerified.join("\n"), re);
  });

unverified("the row press was not observed", (f) => (f.rowPress = null), /row press/i);
unverified("the row was found but the press was not delivered", (f) => (f.rowPress.pressed = false), /row press/i);
unverified("the chip step never ran (no observation)", (f) => (f.backChip = null), /chip/i);
unverified("the chip was pressed by nobody", (f) => (f.backChip.pressed = false), /chip/i);

// the same-file row press: a scroll on the SAME page, never a navigation, and the line must really be in view
breaks("the usages row is not in the panel", (f) => (f.rowPress.found = false), /row press.*not found/i);
breaks(
  "the row press navigates to another URL",
  (f) => (f.rowPress.href = `${E.startUrl}#L626`),
  /row press.*(url|navigat)/i,
);
breaks("the row press reloads the page", (f) => (f.rowPress.reloaded = true), /row press.*(reload|navigat)/i);
breaks("the row press leaves line 626 off screen", (f) => (f.rowPress.line = { rendered: true, inView: false }), /626/);
breaks(
  "line 626 is not rendered after the row press",
  (f) => (f.rowPress.line = { rendered: false, inView: false }),
  /626.*not rendered/i,
);
breaks("a successful row jump leaves no Back chip", (f) => (f.rowPress.chipText = null), /chip/i);
breaks("the Back chip names another line", (f) => (f.rowPress.chipText = "Back to line 17"), /chip.*16/i);
breaks(
  "a failed row jump is not excused by a missing chip",
  (f) => {
    f.rowPress.line = { rendered: true, inView: false };
    f.rowPress.chipText = null;
  },
  /626/,
);

// the product Back chip, pressed for real
breaks(
  "the chip is absent when the step ran",
  (f) => (f.backChip = { ...f.backChip, present: false, pressed: false }),
  /chip/i,
);
breaks("the chip lands on a page of another URL", (f) => (f.backChip.href = E.openUrl), /chip.*(url|navigat)/i);
breaks("the chip reloads the page", (f) => (f.backChip.reloaded = true), /chip.*(reload|navigat)/i);
breaks("the chip leaves line 16 off screen", (f) => (f.backChip.line = { rendered: true, inView: false }), /chip.*16/i);
breaks("the chip stays after it was used", (f) => (f.backChip.chipAfter = true), /chip.*(still|stays)/i);

test("a hard failure and an unobserved step are both reported; the failure wins", () => {
  const f = good();
  f.rowPress.line = { rendered: true, inView: false };
  f.backChip = null;
  const v = judgePyLive(f, E);
  assert.equal(v.ok, false);
  assert.match(v.reasons.join("\n"), /626/);
  assert.match(v.notVerified.join("\n"), /chip/i);
});

test("registry: an unobserved chip or row step is NOT_RUN (NOT_VERIFIED), never PASS and never FAIL", () => {
  const f = good();
  f.backChip = null;
  const r = evaluate("g2", { journey: f }, { language: "python", ids: ["GJ-PY-JOURNEY-001"], pythonBuild: true });
  assert.equal(r[0].status, "NOT_RUN");
  assert.match(r[0].reasons.join("\n"), /NOT_VERIFIED.*chip/i);
  assert.deepEqual(overall(r), { status: "NOT_RUN", exitCode: EXIT.NOT_RUN });
  const g = good();
  g.rowPress.line = { rendered: true, inView: false };
  const bad = evaluate("g2", { journey: g }, { language: "python", ids: ["GJ-PY-JOURNEY-001"], pythonBuild: true });
  assert.equal(bad[0].status, "FAIL");
});

test("registry: an unobserved row press is NOT_RUN end to end, and a chip with no row press stays NOT_VERIFIED", () => {
  const f = good();
  f.rowPress = null;
  const r = evaluate("g2", { journey: f }, { language: "python", ids: ["GJ-PY-JOURNEY-001"], pythonBuild: true });
  assert.equal(r[0].status, "NOT_RUN");
  assert.match(r[0].reasons.join("\n"), /NOT_VERIFIED.*(row|press)/i);
  assert.deepEqual(overall(r), { status: "NOT_RUN", exitCode: EXIT.NOT_RUN });
});

test("registry: judged mandatory only in a Python-routing build; otherwise a non-mandatory NOT_RUN", () => {
  const without = evaluate("g2", { journey: good() }, { language: "python", ids: ["GJ-PY-JOURNEY-001"] });
  assert.equal(without[0].status, "NOT_RUN");
  assert.equal(without[0].mandatory, false);
  const withBuild = evaluate(
    "g2",
    { journey: good() },
    { language: "python", ids: ["GJ-PY-JOURNEY-001"], pythonBuild: true },
  );
  assert.equal(withBuild[0].status, "PASS");
  assert.deepEqual(overall(withBuild), { status: "PASS", exitCode: EXIT.PASS });
  const blocked = evaluate(
    "g2",
    { journey: { blocked: "rate limit" } },
    { language: "python", ids: ["GJ-PY-JOURNEY-001"], pythonBuild: true },
  );
  assert.equal(overall(blocked).exitCode, EXIT.BLOCKED);
  const missing = evaluate("g2", {}, { language: "python", ids: ["GJ-PY-JOURNEY-001"], pythonBuild: true });
  assert.equal(overall(missing).exitCode, EXIT.NOT_RUN);
});
