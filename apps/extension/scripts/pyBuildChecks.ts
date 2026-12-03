// The Python part of check-built, as a function so it can be tested on fixture builds (ADR-0010). `files` are the regular files of the
// build output; `read` reads one as text. Returns the errors; evidence goes to `log`.
import { pyEngineState } from "../src/gates/py-engine-state.ts";
import { PY_WORKER_FILE } from "../src/indexer/py/pyWorkerFiles.ts";
import { builtPyWorkerLint } from "./offscreenAstLint.ts";

export function pyBuildProblems(
  files: readonly string[],
  read: (rel: string) => string,
  log: (line: string) => void,
): string[] {
  const errors: string[] = [];
  if (files.includes(PY_WORKER_FILE))
    errors.push(...builtPyWorkerLint(log)(read(PY_WORKER_FILE)).map((e) => `${PY_WORKER_FILE}: ${e}`));
  else log(`pyWorker lint: NOT_INCLUDED (${PY_WORKER_FILE} is not in the build)`);
  const engine = pyEngineState(files);
  for (const l of engine.lines) log(l);
  errors.push(...engine.errors);
  return errors;
}
