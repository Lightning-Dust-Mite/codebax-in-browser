import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeClickNavigation } from "./ghLib.mjs";
import { rowOfText, rowUrl } from "./rowClick.mjs";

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
