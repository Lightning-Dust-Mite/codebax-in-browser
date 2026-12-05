// The Python part of check-built, as a function so it can be tested on fixture builds (ADR-0010). `files` are the regular files of the
// build output; `read` reads one as text. Returns the errors; evidence goes to `log`.
import { type PyEngineVerdict, pyEngineState } from "../src/gates/py-engine-state.ts";
import { PY_ENGINE_FILES, PY_WORKER_FILE } from "../src/indexer/py/pyWorkerFiles.ts";
import { analyzePyWorkerBundle, builtPyWorkerLint } from "./offscreenAstLint.ts";
import { type PyFlagObservation, pyFlagProblems } from "./pyFlag.ts";

/**
 * `verify` judges the engine and typeshed files of the build against the lock (verifyPyEngine on the built `pyright/` directory); it
 * is only called when both files are present. `require` makes an absent engine an error (CODEBAX_REQUIRE_PY_ENGINE=1). `flag`, when
 * given, is the observed build-derived routing flag (scripts/pyFlag.ts): it must be on iff the engine state is INCLUDED.
 */
export type PyBuildOptions = { verify?: () => PyEngineVerdict; require?: boolean; flag?: PyFlagObservation };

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
  if (options.flag !== undefined) {
    const flagErrors = pyFlagProblems(options.flag, engine.state === "INCLUDED");
    log(`py flag: routing ${options.flag.enabled === undefined ? "UNKNOWN" : options.flag.enabled ? "ON" : "OFF"}`);
    errors.push(...flagErrors);
  }
  return errors;
}

/**
 * Is `pyWorker.js` in the build and does it pass its own lint profile? The offscreen lint honours its one `new Worker("/pyWorker.js")`
 * only then (ADR-0010 decision 5), so this is judged before the offscreen chunk and is false on any doubt: an absent file or a read
 * failure. The same file is reported with its errors by `pyBuildProblems`; this only decides the offscreen allowance.
 */
export function pyWorkerVerified(files: readonly string[], read: (rel: string) => string): boolean {
  if (!files.includes(PY_WORKER_FILE)) return false;
  try {
    return analyzePyWorkerBundle(read(PY_WORKER_FILE)).errors.length === 0;
  } catch {
    return false;
  }
}
