// Budget gate (ADR-0002): the always-loaded content script must stay <= 5 KB gzip. Fails the build when exceeded.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const BUDGET_GZ_BYTES = 5 * 1024;
const dir = path.resolve(import.meta.dirname, "..", ".output", "chrome-mv3", "content-scripts");
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".js")) : [];
if (files.length === 0) {
  console.error(`size gate: no content script found in ${dir}`);
  process.exit(1);
}
let total = 0;
for (const f of files) {
  const gz = zlib.gzipSync(fs.readFileSync(path.join(dir, f)), { level: 9 }).length;
  total += gz;
  console.log(`size gate: ${f} = ${gz} B gzip`);
}
if (total > BUDGET_GZ_BYTES) {
  console.error(`size gate: content scripts ${total} B gzip exceed the ${BUDGET_GZ_BYTES} B budget`);
  process.exit(1);
}
console.log(`size gate: ok (${total} B <= ${BUDGET_GZ_BYTES} B)`);
