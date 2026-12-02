// Budget gate (ADR-0002): the always-loaded content script must stay <= 5 KB gzip. Fails the build when exceeded.
// Fail-closed: it sums every file the BUILT MANIFEST declares for content scripts (js and css), and fails if one is missing.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const BUDGET_GZ_BYTES = 5 * 1024;
const outDir = path.resolve(import.meta.dirname, "..", ".output", "chrome-mv3");
const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
const declared = (manifest.content_scripts ?? []).flatMap((cs) => [...(cs.js ?? []), ...(cs.css ?? [])]);
if (declared.length === 0) {
  console.error("size gate: the built manifest declares no content script files");
  process.exit(1);
}
let total = 0;
for (const rel of declared) {
  const file = path.join(outDir, rel);
  if (!fs.existsSync(file)) {
    console.error(`size gate: declared content script file is missing: ${rel}`);
    process.exit(1);
  }
  const gz = zlib.gzipSync(fs.readFileSync(file), { level: 9 }).length;
  total += gz;
  console.log(`size gate: ${rel} = ${gz} B gzip`);
}
if (total > BUDGET_GZ_BYTES) {
  console.error(`size gate: content scripts ${total} B gzip exceed the ${BUDGET_GZ_BYTES} B budget`);
  process.exit(1);
}
console.log(`size gate: ok (${total} B <= ${BUDGET_GZ_BYTES} B)`);
