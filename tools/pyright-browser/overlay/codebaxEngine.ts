// Pyright engine entry for CodeBax (CIB-22, ADR 0003 addendum). Copied by build.ts to
// packages/pyright-internal/src/codebax/ in the pinned checkout and bundled by rspack.codebax.config.js; it replaces upstream
// worker.ts / BrowserFileSystem / browserConnection (no XHR, no fetch, no SharedArrayBuffer cancellation).
// It never launches a Python interpreter (NoAccessHost) and reads only the snapshot and typeshed stdlib it is given.
// Cancellation is not handled here: the host terminates the worker, so CancellationToken.None is passed.
import { CancellationToken } from "vscode-languageserver";

import { CacheManager } from "../analyzer/cacheManager";
import { ImportResolver } from "../analyzer/importResolver";
import { Program } from "../analyzer/program";
import type { CaseSensitivityDetector } from "../common/caseSensitivityDetector";
import { ConfigOptions } from "../common/configOptions";
import { NullConsole } from "../common/console";
import { NoAccessHost } from "../common/host";
import { createServiceProvider } from "../common/serviceProviderExtensions";
import { Uri } from "../common/uri/uri";
import { PyrightFileSystem } from "../pyrightFileSystem";
import { REPO_ROOT, SnapshotFileSystem, TYPESHED_ROOT } from "./snapshotFileSystem";

const caseSensitive: CaseSensitivityDetector = { isCaseSensitive: () => true };

export interface CodebaxEngineInput {
  /** Snapshot key -> text, served read-only under `/repo`. */
  repo: ReadonlyMap<string, string>;
  /** Path relative to typeshed `stdlib` (including `VERSIONS`) -> text, served under `/typeshed/stdlib`. */
  stdlib: ReadonlyMap<string, string>;
}

export interface CodebaxFileResult {
  /** Snapshot key. */
  path: string;
  diagnosticCount: number;
}

export interface CodebaxEngine {
  readonly program: Program;
  /** Parses and checks every `.py`/`.pyi` file of the snapshot; synchronous and not interruptible. */
  analyze(): CodebaxFileResult[];
}

export function createCodebaxEngine(input: CodebaxEngineInput): CodebaxEngine {
  const fileSystem = new SnapshotFileSystem(input.repo, input.stdlib, (p) => Uri.file(p, caseSensitive));
  const logger = new NullConsole();
  const services = createServiceProvider(new PyrightFileSystem(fileSystem), caseSensitive, logger, new CacheManager());
  const host = new NoAccessHost();

  const configOptions = new ConfigOptions(Uri.file(REPO_ROOT, caseSensitive));
  configOptions.typeshedPath = Uri.file(TYPESHED_ROOT, caseSensitive);
  configOptions.checkOnlyOpenFiles = false;
  configOptions.ensureDefaultPythonVersion(host, logger);
  configOptions.ensureDefaultPythonPlatform(host, logger);

  const program = new Program(new ImportResolver(services, configOptions, host), configOptions, services);
  const prefix = `${REPO_ROOT}/`;

  return {
    program,
    analyze() {
      const keys = [...input.repo.keys()].filter((k) => /\.pyi?$/.test(k)).sort();
      program.setTrackedFiles(keys.map((k) => Uri.file(prefix + k, caseSensitive)));
      program.analyze(undefined, CancellationToken.None);
      return program.getDiagnostics(configOptions, /* reportDeltasOnly */ false).map((d) => ({
        path: d.fileUri.getPath().slice(prefix.length),
        diagnosticCount: d.diagnostics.length,
      }));
    },
  };
}
