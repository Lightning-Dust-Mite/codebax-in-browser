// Copies the CI-built Python engine into the built extension (ADR-0010 decision 3). Runs between `wxt build` and check-built.
// Only when CODEBAX_PY_ENGINE_DIR names the directory holding codebaxEngine.js and typeshed-stdlib.js (the pyright-overlay-build
// artifact); without it the build stays engine-less (NOT_INCLUDED, never a PASS). CODEBAX_REQUIRE_PY_ENGINE=1 makes absence an error.
// This only copies bytes; check-built (pyBuildProblems) verifies them against py-engine.lock.json.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PY_ENGINE_FILES } from "../src/indexer/py/pyWorkerFiles.ts";
import { browserFromArgs, outputDirFor } from "./targetBrowser.ts";

export type CopyResult = { ok: boolean; lines: string[] };

export function copyPyEngine(env: Record<string, string | undefined>, outDir: string): CopyResult {
  const src = env["CODEBAX_PY_ENGINE_DIR"];
  const require = env["CODEBAX_REQUIRE_PY_ENGINE"] === "1";
  if (src === undefined || src === "") {
    if (require)
      return { ok: false, lines: ["py engine copy: CODEBAX_REQUIRE_PY_ENGINE=1 but CODEBAX_PY_ENGINE_DIR is not set"] };
    return { ok: true, lines: ["py engine copy: NOT_INCLUDED (CODEBAX_PY_ENGINE_DIR is not set); engine-less build"] };
  }
  const lines: string[] = [];
  const planned: [string, string][] = [];
  for (const rel of PY_ENGINE_FILES) {
    const from = path.join(src, path.posix.basename(rel));
    const st = fs.lstatSync(from, { throwIfNoEntry: false });
    if (st === undefined) return { ok: false, lines: [`py engine copy: ${from} is missing`] };
    if (!st.isFile()) return { ok: false, lines: [`py engine copy: ${from} is not a regular file`] };
    planned.push([from, path.join(outDir, rel)]);
  }
  // The destination must not be a link either: a symlinked pyright/ or target file would write outside the build output.
  for (const [, to] of planned)
    for (const p of [path.dirname(to), to]) {
      const st = fs.lstatSync(p, { throwIfNoEntry: false });
      if (st?.isSymbolicLink() === true) return { ok: false, lines: [`py engine copy: destination ${p} is a symlink`] };
    }
  for (const [from, to] of planned) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    lines.push(`py engine copy: ${from} -> ${to}`);
  }
  return { ok: true, lines };
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = outputDirFor(browserFromArgs(process.argv.slice(2)));
  const r = copyPyEngine(process.env, outDir);
  for (const l of r.lines) (r.ok ? console.log : console.error)(l);
  process.exitCode = r.ok ? 0 : 1;
}
