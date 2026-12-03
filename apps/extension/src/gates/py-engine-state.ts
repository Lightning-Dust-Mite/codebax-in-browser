import { PY_ENGINE_FILES, PY_WORKER_FILE } from "../indexer/py/pyWorkerFiles.ts";

// Three-state report for the Python engine in a build (ADR-0010 decision 3). Pure: the caller supplies the regular files of the
// build output (listBuildEntries, links excluded). NOT_INCLUDED is a valid engine-less build of the TypeScript product, but it carries
// no Python claim and is never reported as PASS, unless the build demanded the engine (CODEBAX_REQUIRE_PY_ENGINE=1), when absence is
// an error. Presence alone never passes: INCLUDED is accepted only with a content verdict (scripts/pyEngine.ts verifyPyEngine: sha256,
// size and the finding multiset equal the lock) that is ok; without a verdict it is refused (fail closed).

export type PyEngineState = "INCLUDED" | "NOT_INCLUDED" | "FAIL";
export type PyEngineReport = { state: PyEngineState; lines: string[]; errors: string[] };

/** The part of scripts/pyEngine.ts `Verdict` this gate needs (that module imports `typescript`, which shipped sources must not reach). */
export type PyEngineVerdict = { ok: boolean; errors: readonly string[] };
export type PyEngineOptions = { verdict?: PyEngineVerdict; require?: boolean };

export function pyEngineState(files: readonly string[], options: PyEngineOptions = {}): PyEngineReport {
  const present = PY_ENGINE_FILES.filter((f) => files.includes(f));
  const stray = files.filter((f) => f.startsWith("pyright/") && !(PY_ENGINE_FILES as readonly string[]).includes(f));
  const errors: string[] = [];
  if (present.length === 1)
    errors.push(`py engine: exactly one of ${PY_ENGINE_FILES.join(" and ")} is present (${present[0]})`);
  for (const f of stray) errors.push(`py engine: unexpected file in pyright/: ${f}`);
  if (present.length > 0 && !files.includes(PY_WORKER_FILE))
    errors.push(`py engine: engine files are present but ${PY_WORKER_FILE} is not`);
  if (errors.length > 0) return { state: "FAIL", lines: ["py engine: FAIL"], errors };
  if (present.length === 0 && options.require === true)
    return {
      state: "FAIL",
      lines: ["py engine: FAIL (required but absent)"],
      errors: [`py engine: ${PY_ENGINE_FILES.join(" and ")} are required (CODEBAX_REQUIRE_PY_ENGINE=1) but absent`],
    };
  if (present.length === 0)
    return {
      state: "NOT_INCLUDED",
      lines: [
        `py engine: NOT_INCLUDED (${PY_ENGINE_FILES.join(", ")} absent): a valid engine-less build, with no Python claim; this is not a PASS`,
      ],
      errors: [],
    };
  // Fail closed (C1): presence by name is not verification. Without a content verdict an included engine is refused: arbitrary JS at
  // these paths must never pass the build gate.
  const verdict = options.verdict;
  if (verdict === undefined)
    return {
      state: "INCLUDED",
      lines: ["py engine: INCLUDED (both files present), content NOT_VERIFIED"],
      errors: ["py engine present but content profile/lock verification was not run: refusing INCLUDED"],
    };
  if (!verdict.ok)
    return {
      state: "FAIL",
      lines: ["py engine: FAIL (content verification against the lock failed)"],
      errors: verdict.errors.map((e) => `py engine: ${e}`),
    };
  return {
    state: "INCLUDED",
    lines: ["py engine: INCLUDED (sha256, size and finding multiset equal py-engine.lock.json)"],
    errors: [],
  };
}
