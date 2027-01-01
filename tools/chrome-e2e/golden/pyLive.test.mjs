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
