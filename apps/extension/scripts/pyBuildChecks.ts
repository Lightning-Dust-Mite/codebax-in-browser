// The Python part of check-built, as a function so it can be tested on fixture builds (ADR-0010). `files` are the regular files of the
// build output; `read` reads one as text. Returns the errors; evidence goes to `log`.
import { type PyEngineVerdict, pyEngineState } from "../src/gates/py-engine-state.ts";
import { PY_ENGINE_FILES, PY_WORKER_FILE } from "../src/indexer/py/pyWorkerFiles.ts";
import { builtPyWorkerLint } from "./offscreenAstLint.ts";

/**
 * `verify` judges the engine and typeshed files of the build against the lock (verifyPyEngine on the built `pyright/` directory); it
 * is only called when both files are present. `require` makes an absent engine an error (CODEBAX_REQUIRE_PY_ENGINE=1).
 */
export type PyBuildOptions = { verify?: () => PyEngineVerdict; require?: boolean };

export function pyBuildProblems(
  files: readonly string[],
  read: (rel: string) => string,
  log: (line: string) => void,
  options: PyBuildOptions = {},
): string[] {
  const errors: string[] = [];
  if (files.includes(PY_WORKER_FILE))
    errors.push(...builtPyWorkerLint(log)(read(PY_WORKER_FILE)).map((e) => `${PY_WORKER_FILE}: ${e}`));
  else log(`pyWorker lint: NOT_INCLUDED (${PY_WORKER_FILE} is not in the build)`);
  const bothPresent = PY_ENGINE_FILES.every((f) => files.includes(f));
  const verdict = bothPresent && options.verify !== undefined ? options.verify() : undefined;
  const engine = pyEngineState(files, {
    ...(verdict === undefined ? {} : { verdict }),
    require: options.require === true,
  });
  for (const l of engine.lines) log(l);
  errors.push(...engine.errors);
  return errors;
}
