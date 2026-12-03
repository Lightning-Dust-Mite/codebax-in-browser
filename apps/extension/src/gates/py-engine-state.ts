import { PY_ENGINE_FILES, PY_WORKER_FILE } from "../indexer/py/pyWorkerFiles.ts";

// Three-state report for the Python engine in a build (ADR-0010 decision 3). Pure: the caller supplies the regular files of the
// build output (listBuildEntries, links excluded). NOT_INCLUDED is a valid engine-less build of the TypeScript product, but it carries
// no Python claim and is never reported as PASS. Presence is all this checks: the engine and typeshed content profiles and the lock
// (sha256, size, reviewed findings) are separate, later changes, so INCLUDED is refused with an error until they are wired.

export type PyEngineState = "INCLUDED" | "NOT_INCLUDED" | "FAIL";
export type PyEngineReport = { state: PyEngineState; lines: string[]; errors: string[] };

export function pyEngineState(files: readonly string[]): PyEngineReport {
  const present = PY_ENGINE_FILES.filter((f) => files.includes(f));
  const stray = files.filter((f) => f.startsWith("pyright/") && !(PY_ENGINE_FILES as readonly string[]).includes(f));
  const errors: string[] = [];
  if (present.length === 1)
    errors.push(`py engine: exactly one of ${PY_ENGINE_FILES.join(" and ")} is present (${present[0]})`);
  for (const f of stray) errors.push(`py engine: unexpected file in pyright/: ${f}`);
  if (present.length > 0 && !files.includes(PY_WORKER_FILE))
    errors.push(`py engine: engine files are present but ${PY_WORKER_FILE} is not`);
  if (errors.length > 0) return { state: "FAIL", lines: ["py engine: FAIL"], errors };
  if (present.length === 0)
    return {
      state: "NOT_INCLUDED",
      lines: [
        `py engine: NOT_INCLUDED (${PY_ENGINE_FILES.join(", ")} absent): a valid engine-less build, with no Python claim; this is not a PASS`,
      ],
      errors: [],
    };
  // Fail closed (C1): presence by name is not verification. Until the engine and typeshed content profiles and the lock check are wired
  // into check-built, an included engine is refused: arbitrary JS at these paths must never pass the build gate.
  return {
    state: "INCLUDED",
    lines: ["py engine: INCLUDED (both files present), content NOT_VERIFIED"],
    errors: [
      "py engine present but content profile/lock verification is not implemented: refusing INCLUDED (pyright/ files are not linted)",
    ],
  };
}
