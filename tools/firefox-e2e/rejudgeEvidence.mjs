// CIB-152: re-compute every committed result's verdict with the current judgeProduct and compare it with the stored one. Read-only.
//   node tools/firefox-e2e/rejudgeEvidence.mjs [evidence dir]   (default: the CIB-152 2026-12-10 evidence directory)
// Exit 0 when every stored verdict (checks and pass) equals the recomputed one. Runs no browser.
// The one-time rewrite that produced `verdictAtRun`/`rejudgedWith` (default-* and idle5s-* files) is `rejudgeEvidenceApply.mjs`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judgeProduct } from "./productRun.mjs";

const dir =
  process.argv[2] ??
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../docs/engineering/evidence/CIB-152/product-background-real-index-2026-12-10",
  );
let bad = 0;
for (const f of fs
  .readdirSync(dir)
  .filter((x) => x.endsWith(".json"))
  .sort()) {
  const r = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const v = judgeProduct(r);
  const pass = v.pass && r.error === undefined;
  const same = JSON.stringify(v.checks) === JSON.stringify(r.verdict.checks) && pass === r.pass;
  if (!same) bad++;
  console.log(
    `${same ? "MATCH   " : "MISMATCH"} ${f} pass=${pass} checks=${v.checks.map((c) => c.result[0]).join("")}`,
  );
}
process.exitCode = bad === 0 ? 0 : 1;
