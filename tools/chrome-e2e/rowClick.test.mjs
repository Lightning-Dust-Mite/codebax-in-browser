import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeClickNavigation } from "./ghLib.mjs";
import { ROW_ASSERTION, rowOfText, rowUrl, runRowClick } from "./rowClick.mjs";

const ID = { owner: "o", repo: "r", sha: "a".repeat(40) };

test("rowOfText reads the path and line of a row button and nothing else", () => {
  assert.deepEqual(rowOfText('<button type="button" data-row="0">src/main.ts line 4</button>'), {
    path: "src/main.ts",
    line: 4,
  });
  assert.equal(rowOfText("<button>Show more</button>"), null);
  assert.equal(rowOfText("<button>src/a b.ts line 4</button>"), null);
});

test("rowUrl is the permalink of the displayed commit and the row's own path", () => {
  assert.equal(rowUrl(ID, "src/main.ts"), `https://github.com/o/r/blob/${"a".repeat(40)}/src/main.ts`);
});

test("a row navigation to another commit or another path is judged wrong, the expected one exact", () => {
  const url = rowUrl(ID, "src/main.ts");
  const doc = (u) => ({ url: u, kind: "not-in-fixture", resourceType: "Document", t: 10 });
  assert.deepEqual(judgeClickNavigation([doc(url)], ID, 0, [url]), { exact: [url], wrong: [] });
  const other = `https://github.com/o/r/blob/${"b".repeat(40)}/src/main.ts`;
  assert.deepEqual(judgeClickNavigation([doc(other)], ID, 0, [url]).wrong, [other]);
  assert.deepEqual(judgeClickNavigation([doc(rowUrl(ID, "src/util.ts"))], ID, 0, [url]).wrong, [
    rowUrl(ID, "src/util.ts"),
  ]);
});

/** A phase context that records assertions and steps; `cdp.send` answers a page with no usages panel unless overridden. */
function fakeContext(over = {}) {
  const assertions = [];
  const steps = [];
  const c = {
    cdp: {
      send: async (method) => (method === "DOM.getDocument" ? { root: { nodeName: "#document", children: [] } } : {}),
    },
    pageSession: "s",
    sleep: async () => undefined,
    now: () => 0,
    assertion: (id, ok, detail) => assertions.push({ id, ok, detail }),
    step: (id, status, detail) => steps.push({ id, status, detail }),
    evidence: { informational: {} },
    evalPage: async () => "{}",
    press: async () => undefined,
    uiState: async () => ({ stale: false }),
    handled: [],
    identity: ID,
    currentPath: "src/main.ts",
    openPanel: async () => ({ usages: true }),
    ...over,
  };
  return { c, assertions, steps };
}
const failed = (assertions) => assertions.filter((a) => a.id === ROW_ASSERTION && a.ok === false);

test("the run fails when the panel never opens with rows", async () => {
  const { c, assertions } = fakeContext({ openPanel: async () => null });
  await runRowClick(c);
  assert.equal(failed(assertions).length, 1);
  assert.match(failed(assertions)[0].detail.reason, /did not open/);
});

test("the run fails when no row of another file can be read from the panel", async () => {
  const { c, assertions } = fakeContext();
  await runRowClick(c);
  assert.equal(failed(assertions).length, 1);
  assert.match(failed(assertions)[0].detail.reason, /no row of another file/);
});

test("the run fails, never skips, when a step throws", async () => {
  const { c, assertions } = fakeContext({
    cdp: {
      send: async () => {
        throw new Error("target closed");
      },
    },
  });
  await runRowClick(c);
  assert.equal(failed(assertions).length, 1);
  assert.match(failed(assertions)[0].detail.reason, /threw: target closed/);
});
