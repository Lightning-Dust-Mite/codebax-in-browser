// Counts TypeScript files that parse without syntactic diagnostics (docs/corpus/PROTOCOL.md rule 4).
// usage: node ts_parse_rate.ts <root dir> <files.json (array of relative paths)>   env TS_MODULE_DIR = directory containing node_modules/typescript
// Reads source text only; nothing is executed or installed. Output: JSON {parsed, total, tsVersion, failed: string[]}.

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

interface TsApi {
  version: string;
  transpileModule(
    source: string,
    options: { reportDiagnostics: boolean; fileName: string; compilerOptions: Record<string, unknown> },
  ): {
    diagnostics?: readonly unknown[];
  };
}

const [root, filesJson] = process.argv.slice(2);
const tsDir = process.env["TS_MODULE_DIR"];
if (root === undefined || filesJson === undefined || tsDir === undefined) {
  console.error("usage: TS_MODULE_DIR=<dir> node ts_parse_rate.ts <root> <files.json>");
  process.exit(2);
}
const ts = createRequire(path.join(tsDir, "noop.js"))("typescript") as TsApi;
const files = JSON.parse(fs.readFileSync(filesJson, "utf8")) as string[];
const MAX_BYTES = 2_000_000; // very large files count as not parsed (and are reported), never as parsed
let parsed = 0;
const failed: string[] = [];
for (const rel of files) {
  const full = path.join(root, rel);
  try {
    if (fs.statSync(full).size > MAX_BYTES) throw new Error("file too large");
    const out = ts.transpileModule(fs.readFileSync(full, "utf8"), {
      reportDiagnostics: true,
      fileName: rel,
      compilerOptions: { jsx: 1, allowJs: false, noResolve: true },
    });
    if ((out.diagnostics ?? []).length === 0) parsed += 1;
    else failed.push(rel);
  } catch {
    failed.push(rel);
  }
}
console.log(JSON.stringify({ parsed, total: files.length, tsVersion: ts.version, failed: failed.slice(0, 50) }));
