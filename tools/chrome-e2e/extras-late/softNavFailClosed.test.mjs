import assert from "node:assert/strict";
import { test } from "node:test";
import { finalDetail, judgeControls, judgeFailClosed } from "./softNavFailClosed.mjs";

const good = {
  staleBeforeClick: false,
  sameDocument: true,
  definitionNavigations: 0,
  definitionStaleChip: true,
  newWorkerApiRequests: 0,
  shardMessages: 0,
  altRows: 0,
  altStaleChip: true,
  noReloadBeforeRefresh: true,
};

test("judgeFailClosed: no navigation, no worker traffic, stale chip, no rows, no reload is the pass", () => {
  assert.equal(judgeFailClosed(good).ok, true);
});

test("judgeFailClosed: each observation is a must-happen, a deviation is a failure naming it", () => {
  for (const [k, v] of Object.entries({
    staleBeforeClick: true,
    sameDocument: false,
    definitionNavigations: 1,
    definitionStaleChip: false,
    newWorkerApiRequests: 1,
    shardMessages: 1,
    altRows: 2,
    altStaleChip: false,
    noReloadBeforeRefresh: false,
  })) {
    const r = judgeFailClosed({ ...good, [k]: v });
    assert.equal(r.ok, false, k);
    assert.equal(r.problems.length, 1, k);
  }
  assert.equal(judgeFailClosed({ ...good, shardMessages: -1 }).ok, false); // an unreadable counter is not zero
});

test("judgeFailClosed: a chip already present (or unreadable) before the click is not attributed to the click", () => {
  assert.equal(judgeFailClosed({ ...good, staleBeforeClick: true }).ok, false);
  assert.equal(judgeFailClosed({ ...good, staleBeforeClick: null }).ok, false);
  assert.match(judgeFailClosed({ ...good, staleBeforeClick: true }).problems[0], /already present/);
});

test("judgeControls: the counter is only believed after the extension's own send was counted (positive control)", () => {
  const ok = { trustedEntryChange: true, counter: "wrapped", positiveControlMessages: 1 };
  assert.equal(judgeControls(ok).ok, true);
  const zero = judgeControls({ ...ok, positiveControlMessages: 0 });
  assert.equal(zero.ok, false);
  assert.match(zero.unmet[0], /positive control/);
  assert.equal(judgeControls({ ...ok, counter: "not-wrapped" }).ok, false);
  assert.equal(judgeControls({ ...ok, trustedEntryChange: false }).ok, false);
  assert.equal(judgeControls({ trustedEntryChange: false, counter: "x", positiveControlMessages: 0 }).unmet.length, 3);
});

test("finalDetail: never empty on a failure, and a pass without rows or refresh says exactly what is missing", () => {
  const pass = { ok: true, problems: [] };
  assert.match(finalDetail(pass, { rows: 3, refreshOk: true }), /counter proven by a real send/);
  assert.match(finalDetail(pass, { rows: 0, refreshOk: true }), /showed 0 usages row/);
  assert.match(finalDetail(pass, { rows: 3, refreshOk: false }), /Refresh did not reload/);
  assert.notEqual(finalDetail({ ok: false, problems: ["x"] }, { rows: 3, refreshOk: true }), "");
  for (const rows of [0, 5])
    for (const refreshOk of [true, false]) assert.notEqual(finalDetail(pass, { rows, refreshOk }), "");
});

// ---- run(env) with a fake environment: a control that is not met must FAIL the run, never pass or skip silently (CIB-220 CB03-T03) ----

const EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";
const PAGE_URL = "https://fixture.test/blob/main.ts";
const TARGET_URL = "https://fixture.test/blob/util.ts";

/**
 * A fake harness environment. `isolated`: whether the extension's isolated-world context exists; `counter`: what the counter wrapper
 * reports; `sent`: the messages the counter has seen when read.
 */
function fakeEnv({ isolated = true, counter = "wrapped", sent = ["usages"] } = {}) {
  const assertions = [];
  const steps = [];
  const cdp = {
    onEvent: null,
    async send(method, params) {
      if (method === "Runtime.enable" && isolated) {
        cdp.onEvent?.({
          method: "Runtime.executionContextCreated",
          sessionId: "page-session",
          params: {
            context: {
              id: 7,
              name: "Codebax in Browser",
              origin: `chrome-extension://${EXTENSION_ID}`,
              auxData: { type: "isolated", isDefault: false },
            },
          },
        });
      }
      if (method !== "Runtime.evaluate") return {};
      const expression = params.expression;
      if (expression.includes("rt.sendMessage")) return { result: { value: counter } };
      if (expression === "globalThis.__cibSent") return { result: { value: sent } };
      return { result: { value: [] } };
    },
  };
  const evalPage = async (expression) => {
    if (expression.includes("readyState")) return true;
    if (expression.includes("getBoundingClientRect")) return { x: 10, y: 10 };
    if (expression.includes("__entryEvents") && expression.includes("pushState")) return "m1";
    if (expression.trim() === "window.__entryEvents") return [{ trusted: true }];
    return null;
  };
  const env = {
    cdp,
    pageSession: "page-session",
    sleep: async () => {},
    waitFor: async (_name, check) => check(),
    now: () => 0,
    evalPage,
    press: async () => {},
    uiState: async () => ({ stale: false }),
    domPanel: async () => ({ rowIds: [], regionId: null }),
    assertion: (id, ok, detail) => assertions.push({ id, ok, detail }),
    step: (id, status, detail) => steps.push({ id, status, detail }),
    evidence: { informational: {} },
    extensionId: EXTENSION_ID,
    pageUrl: PAGE_URL,
    targetUrl: TARGET_URL,
    handled: [],
    apiLog: [],
    identity: { owner: "o", repo: "r", sha: "a".repeat(40) },
    line: 4,
    defMod: 2,
  };
  return { env, assertions, steps };
}

for (const [name, options, wanted] of [
  ["no isolated world was found", { isolated: false }, /message counter not installed \(isolated world not found\)/],
  [
    "the message counter could not be installed",
    { counter: "not-wrapped" },
    /message counter not installed \(not-wrapped\)/,
  ],
  ["the extension's own send was never counted", { sent: [] }, /positive control: .* sent 0 message/],
]) {
  test(`run: when ${name} the run fails with an assertion naming the unmet control`, async () => {
    const { run } = await import("./softNavFailClosed.mjs");
    const { env, assertions, steps } = fakeEnv(options);
    await run(env);
    const failed = assertions.filter((a) => a.ok === false);
    assert.ok(failed.length >= 1, "at least one failing assertion");
    assert.match(JSON.stringify(failed[0].detail), wanted);
    assert.equal(
      steps.some((s) => s.id === "soft-nav-fail-closed" && s.status === "NOT_VERIFIED"),
      true,
    );
  });
}
