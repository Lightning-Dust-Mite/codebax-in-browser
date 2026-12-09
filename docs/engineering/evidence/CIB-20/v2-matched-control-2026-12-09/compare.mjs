// Recomputes the matched-control comparison from the raw JSON with the repository's own code.
// usage (from the repository root, after `pnpm install` and `pnpm --filter @codebax/bench build`):
//   node docs/engineering/evidence/CIB-20/v2-matched-control-2026-12-09/compare.mjs
import { readFileSync } from "node:fs";
import { compareToMatchedControl, OFFSETS } from "../../../../../tools/bench/dist/matched-control.js";

const here = new URL(".", import.meta.url);
const read = (rel) => JSON.parse(readFileSync(new URL(rel, here), "utf8"));
const test = read("../v2-reclaim-2026-12-09/v2-reclaim-keepalive.json");
const control = read("./v2-reclaim-control-keepalive.json");
const r = compareToMatchedControl(test, control);
console.log(`test: ${test.mode} @ ${test.provenance.gitCommit.slice(0, 8)}  control: ${control.mode} @ ${control.provenance.gitCommit.slice(0, 8)}`);
console.log(`invalid: ${JSON.stringify(r.invalid)}`);
console.log(`verdict ${r.verdict}; released ${r.released}/${r.cycles} (required ${r.required}); not verified ${r.notVerified}`);
console.log(`cycle | ${OFFSETS.map((o) => `${o} test/control/incr`).join(" | ")}`);
for (const [cycle, row] of r.cells) {
  const cells = OFFSETS.map((o) => {
    const c = row.get(o);
    return c?.status === "measured" ? `${c.testMb}/${c.controlMb}/${c.incrementalMb}` : "NOT_VERIFIED";
  });
  console.log(`${String(cycle).padStart(5)} | ${cells.join(" | ")}`);
}
