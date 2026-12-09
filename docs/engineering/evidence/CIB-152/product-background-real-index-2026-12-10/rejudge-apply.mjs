// CIB-152: the one-time rewrite applied on 2026-12-10 (usage: rejudge-apply.mjs <dir> <harness-rev> <file-prefix>...). It stored the original
// verdict as `verdictAtRun` and the recomputed one as `verdict` for files whose name starts with a prefix (default, idle5s), after the
// early-close judge fix. Do NOT run it again: it would overwrite `verdictAtRun`. Use rejudge.mjs to check.
import fs from "node:fs";
import { judgeProduct } from "../../../../../tools/firefox-e2e/productRun.mjs";
const [dir, rev, ...names] = process.argv.slice(2);
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
  const p = `${dir}/${f}`;
  const r = JSON.parse(fs.readFileSync(p, "utf8"));
  r.harnessRevisionAtRun = "f47fb7f4";
  if (names.some((n) => f.startsWith(n))) {
    r.verdictAtRun = r.verdict;
    r.verdict = judgeProduct(r);
    r.pass = r.verdict.pass && r.error === undefined;
    r.rejudgedWith = rev;
  } else r.harnessRevisionAtRun = rev;
  fs.writeFileSync(p, `${JSON.stringify(r, null, 2)}\n`);
}
