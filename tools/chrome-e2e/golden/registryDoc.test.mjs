// CIB-101: the scenario registry (scenarios.mjs) and the journey table in docs/engineering/GOLDEN-JOURNEYS.md must name the same
// scenarios. A scenario that exists only in code is an unreviewed promise; a row that exists only in the doc is a claim nothing runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SCENARIOS } from "./scenarios.mjs";

const DOC = fileURLToPath(new URL("../../../docs/engineering/GOLDEN-JOURNEYS.md", import.meta.url));

// A doc row may cover siblings with a suffix shorthand: `GJ-PY-IDLE-001 / -002` names GJ-PY-IDLE-001 and GJ-PY-IDLE-002.
function idsOfDocRows(markdown) {
  const ids = [];
  for (const m of markdown.matchAll(/^\| (GJ-[A-Z0-9-]+(?: \/ -\d{3})*) \|/gm)) {
    const [first, ...rest] = m[1].split(" / ");
    ids.push(first);
    const stem = first.replace(/-\d{3}$/, "");
    for (const suffix of rest) ids.push(`${stem}${suffix}`);
  }
  return ids;
}

test("idsOfDocRows expands a suffix shorthand and keeps plain rows", () => {
  const md = ["| GJ-A-B-001 | x |", "| GJ-A-C-001 / -002 | y |", "| not-a-row | z |"].join("\n");
  assert.deepEqual(idsOfDocRows(md), ["GJ-A-B-001", "GJ-A-C-001", "GJ-A-C-002"]);
});

test("every scenario in the registry has a row in GOLDEN-JOURNEYS.md", () => {
  const documented = new Set(idsOfDocRows(readFileSync(DOC, "utf8")));
  const missing = SCENARIOS.map((s) => s.id).filter((id) => !documented.has(id));
  assert.deepEqual(missing, []);
});

test("every journey row in GOLDEN-JOURNEYS.md is a registered scenario", () => {
  const registered = new Set(SCENARIOS.map((s) => s.id));
  const unknown = idsOfDocRows(readFileSync(DOC, "utf8")).filter((id) => !registered.has(id));
  assert.deepEqual(unknown, []);
});

test("scenario ids are unique", () => {
  const ids = SCENARIOS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
});
