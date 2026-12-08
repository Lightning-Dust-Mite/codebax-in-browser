// CIB-152 (ADR-0008 section 14): the build check of the Worker analyzer host bundle, as a function so it is unit-tested on fixture
// builds (tests/analyzerHostLint.test.ts) and check-built calls it unconditionally. For a profile without a Worker host (chromium) it
// returns nothing. For a Worker-host profile (firefox) the bundle is required and judged exactly as the offscreen chunk is: the offscreen
// AST lint profile (no network API, the pinned compiler, exactly one literal new Worker("/pyWorker.js") honoured only against a verified
// pyWorker.js), the packed lib files, and the offscreen size budget. Runs under Node at build time only; not shipped.
import zlib from "node:zlib";
import { TARGET_PROFILES, type TargetProfileId } from "../src/gates/manifest-lint.ts";
import { evaluateOffscreenSize } from "../src/gates/size-gate.ts";
import { LIB_BLOB_MAGIC } from "../src/indexer/ts/libCodec.ts";
import { builtOffscreenLint, type CompilerIdentity } from "./offscreenAstLint.ts";

export type AnalyzerHostLintInput = {
  profile: TargetProfileId;
  /** Bytes of a build file, or null when it is absent. */
  readFile: (rel: string) => Uint8Array | null;
  installedTypescript: CompilerIdentity;
  pyWorkerVerified: boolean;
  log: (line: string) => void;
};

export function analyzerHostProblems(input: AnalyzerHostLintInput): string[] {
  const { profile } = input;
  const hostWorker = TARGET_PROFILES[profile].analyzerWorker;
  if (hostWorker === null) return [];
  const bytes = input.readFile(hostWorker);
  if (bytes === null) return [`${hostWorker} (the ${profile} analyzer host) is missing from the build`];
  const src = Buffer.from(bytes).toString("utf8");
  const errors = builtOffscreenLint(
    input.installedTypescript,
    (l) => input.log(`analyzer host bundle lint (${profile}): ${l}`),
    { pyWorkerVerified: input.pyWorkerVerified, requireWorkerSite: true },
  )(src).map((e) => `${hostWorker}: ${e}`);
  const size = evaluateOffscreenSize([
    { path: hostWorker, raw: bytes.length, gz: zlib.gzipSync(bytes, { level: 9 }).length },
  ]);
  for (const l of size.lines) input.log(`analyzer host size (${profile}): ${l}`);
  errors.push(...size.errors.map((e) => `${hostWorker}: ${e}`));
  if (!src.includes(LIB_BLOB_MAGIC)) errors.push(`${hostWorker} does not contain the packed TypeScript lib files`);
  input.log(`analyzer host bundle lint (${profile}): ${errors.length === 0 ? "ok" : "FAIL"} (${hostWorker})`);
  return errors;
}
