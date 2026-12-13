// GJ-TS-HOVER-001 (CIB-103): the hover judge against the literal H2 headers of docs/engineering/HOVER-SEMANTICS.md, with negative controls.
// The correct observation is hand-written here from the same document (not from the analyzer). No browser: LOCAL_EQUIVALENT evidence of the
// judge only; the scenario is NOT_RUN in a real run until a harness hover step and an in-page hover UI exist.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flowsFromReport } from "./g1.mjs";
import { judgeHover } from "./judge.mjs";
import { EXIT, evaluate, overall } from "./report.mjs";
import { EXPECT } from "./scenarios.mjs";

const ADD = "export function add(a: number, b: number): number";
const good = () => [
  { file: "src/util.ts", line: 1, token: "add", text: ADD },
  { file: "src/main.ts", line: 4, token: "add", text: ADD },
  { file: "src/util.ts", line: 4, token: "Counter", text: "export class Counter" },
];
const status = (observations, expect = EXPECT.g1) =>
  evaluate("g1", { hover: { observations } }, { ids: ["GJ-TS-HOVER-001"], expect })[0];
const withCase = (i, patch) => good().map((o, j) => (j === i ? { ...o, ...patch } : o));

test("the registry literals are the H2 headers (export included)", () => {
  assert.deepEqual(
    EXPECT.g1.hover.cases.map((c) => c.expected),
    [ADD, ADD, "export class Counter"],
  );
});

test("the correct hover observation PASSes, mandatory", () => {
  const r = status(good());
  assert.equal(r.status, "PASS", r.reasons.join("; "));
  assert.equal(r.mandatory, true);
  assert.equal(judgeHover({ observations: good() }, EXPECT.g1).ok, true);
});

test("H4: collapsed whitespace differences still PASS", () => {
  assert.equal(status(withCase(0, { text: "export  function add(a: number,\n  b: number): number " })).status, "PASS");
});

test("negative controls FAIL: header without export (pre-#639 shape), with body, wrong type, null, wrong token, missing", () => {
  const bad = [
    withCase(0, { text: "function add(a: number, b: number): number" }),
    withCase(0, { text: `${ADD} {` }),
    withCase(0, { text: "export function add(a: string, b: number): number" }),
    withCase(2, { text: "class Counter" }),
    withCase(0, { text: null }),
    withCase(0, { token: "Counter" }),
    withCase(0, { line: 2 }),
    good().slice(1),
    [],
  ];
  for (const o of bad) assert.equal(status(o).status, "FAIL", JSON.stringify(o));
  assert.equal(judgeHover({ observations: null }, EXPECT.g1).ok, false);
});

test("negative control: a mutated expected literal FAILs the correct observation", () => {
  const mutated = {
    ...EXPECT.g1,
    hover: { cases: EXPECT.g1.hover.cases.map((c) => ({ ...c, expected: `${c.expected};` })) },
  };
  assert.equal(status(good(), mutated).status, "FAIL");
});

test("without a recorded hover observation the scenario is a non-mandatory NOT_RUN, never PASS, and does not change the run verdict", () => {
  const report = JSON.parse(
    fs.readFileSync(fileURLToPath(new URL("./fixtures/g1-observed-report.json", import.meta.url)), "utf8"),
  );
  const results = evaluate("g1", flowsFromReport(report));
  const h = results.find((x) => x.id === "GJ-TS-HOVER-001");
  assert.equal(h.status, "NOT_RUN");
  assert.equal(h.mandatory, false);
  assert.match(h.reasons[0], /no hover observation/);
  const without = results.filter((x) => x.id !== "GJ-TS-HOVER-001");
  assert.deepEqual(overall(results), overall(without));
});

test("a harness report carrying hoverObservations yields a judged flow; a wrong one FAILs the run", () => {
  const report = JSON.parse(
    fs.readFileSync(fileURLToPath(new URL("./fixtures/g1-observed-report.json", import.meta.url)), "utf8"),
  );
  report.github.informational.hoverObservations = good();
  assert.equal(evaluate("g1", flowsFromReport(report)).find((x) => x.id === "GJ-TS-HOVER-001").status, "PASS");
  report.github.informational.hoverObservations = withCase(1, { text: null });
  const results = evaluate("g1", flowsFromReport(report));
  assert.equal(overall(results).exitCode, EXIT.FAIL);
});
