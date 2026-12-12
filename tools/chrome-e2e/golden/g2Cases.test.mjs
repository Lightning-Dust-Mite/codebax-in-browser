// CIB-144: the live G2 cases added after the 9-PASS/4-NOT_RUN run: idle Dismiss/Escape, Cancel and Try again. Pure judges and the
// registry plan, with negative controls; no browser.
import assert from "node:assert/strict";
import test from "node:test";
import { judgeCancel, judgeIdleDismissed, judgeRetry } from "./judge.mjs";
import { evaluate } from "./report.mjs";
import { byId, CANCELLED_SENTENCE, EXPECT, PARTIAL_SENTENCE, planFor } from "./scenarios.mjs";

const card = (text, ...shown) => ({ text, shown });
const cancelled = card(CANCELLED_SENTENCE, "Try again", "Dismiss");
const finished = card(PARTIAL_SENTENCE, "Dismiss");
const running = card("Indexing 3 of 40 files", "Cancel");

test("the registry plans the idle and cancel/retry cases on G2 and nothing else changed for STALE/PARTIAL", () => {
  assert.deepEqual(planFor(byId("GJ-TS-IDLE-001"), "g2"), { flows: ["idle-dismiss"] });
  assert.deepEqual(planFor(byId("GJ-TS-IDLE-002"), "g2"), { flows: ["idle-escape"] });
  assert.deepEqual(planFor(byId("GJ-TS-CANCEL-001"), "g2"), { flows: ["cancel-retry"] });
  assert.deepEqual(planFor(byId("GJ-TS-RETRY-001"), "g2"), { flows: ["cancel-retry"] });
  assert.equal(planFor(byId("GJ-TS-CANCEL-001"), "g1"), null);
  assert.ok(planFor(byId("GJ-TS-STALE-001"), "g2").gap);
  assert.ok(planFor(byId("GJ-TS-PARTIAL-001"), "g2").gap);
});

test("idle dismissal: no card left passes; a card left, or never observed, fails", () => {
  assert.equal(judgeIdleDismissed({ afterIdleDismiss: [] }).ok, true);
  assert.equal(
    judgeIdleDismissed({ afterIdleDismiss: [card("This version is not indexed yet.", "Dismiss")] }).ok,
    false,
  );
  assert.equal(judgeIdleDismissed({ afterIdleDismiss: null }).ok, false);
});

test("cancel: the cancelled text with Try again and no Cancel passes; each deviation fails", () => {
  assert.equal(judgeCancel({ cancelPressed: true, afterCancel: [cancelled] }).ok, true);
  assert.equal(judgeCancel({ cancelPressed: false, afterCancel: null }).ok, false);
  assert.equal(judgeCancel({ cancelPressed: true, afterCancel: null }).ok, false);
  assert.equal(judgeCancel({ cancelPressed: true, afterCancel: [card("Indexing failed.", "Try again")] }).ok, false);
  assert.equal(judgeCancel({ cancelPressed: true, afterCancel: [card(CANCELLED_SENTENCE, "Dismiss")] }).ok, false);
  assert.equal(
    judgeCancel({ cancelPressed: true, afterCancel: [card(CANCELLED_SENTENCE, "Try again", "Cancel")] }).ok,
    false,
  );
});

test("retry: a second running job then exactly one Partial card with Dismiss only passes; deviations fail", () => {
  const ok = { retryPressed: true, retryRunning: [running], retryEnded: [finished] };
  assert.equal(judgeRetry(ok).ok, true);
  assert.equal(judgeRetry({ ...ok, retryPressed: false }).ok, false);
  assert.equal(judgeRetry({ ...ok, retryRunning: null }).ok, false);
  assert.equal(judgeRetry({ ...ok, retryEnded: null }).ok, false);
  assert.equal(judgeRetry({ ...ok, retryEnded: [card(PARTIAL_SENTENCE, "Dismiss", "Try again")] }).ok, false);
  assert.equal(judgeRetry({ ...ok, retryEnded: [finished, finished] }).ok, false);
});

test("evaluate on G2: the new flows are judged; an unrun or BLOCKED flow is never PASS", () => {
  const flows = {
    "idle-dismiss": { afterIdleDismiss: [] },
    "idle-escape": { afterIdleDismiss: [card("x", "Dismiss")] },
    "cancel-retry": {
      cancelPressed: true,
      afterCancel: [cancelled],
      retryPressed: true,
      retryRunning: [running],
      retryEnded: [finished],
    },
  };
  const r = Object.fromEntries(
    evaluate("g2", flows, {
      expect: EXPECT.g2,
      ids: ["GJ-TS-IDLE-001", "GJ-TS-IDLE-002", "GJ-TS-CANCEL-001", "GJ-TS-RETRY-001"],
    }).map((x) => [x.id, x.status]),
  );
  assert.deepEqual(r, {
    "GJ-TS-IDLE-001": "PASS",
    "GJ-TS-IDLE-002": "FAIL",
    "GJ-TS-CANCEL-001": "PASS",
    "GJ-TS-RETRY-001": "PASS",
  });
  const none = evaluate(
    "g2",
    { "cancel-retry": { blocked: "rate limit" } },
    { expect: EXPECT.g2, ids: ["GJ-TS-RETRY-001", "GJ-TS-IDLE-001"] },
  );
  assert.deepEqual(
    none.map((x) => x.status),
    ["NOT_RUN", "BLOCKED"],
  );
  assert.ok(none.every((x) => x.status !== "PASS"));
});
