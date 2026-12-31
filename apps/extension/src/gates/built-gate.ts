import {
  contentScriptFiles,
  contentScriptShapeErrors,
  LAZY_CHUNK_CALLS,
  lazyImportCount,
  lintChunk,
  lintManifest,
  type TargetProfileId,
} from "./manifest-lint.ts";
import {
  BUDGET_GZ_BYTES,
  evaluateChunkSize,
  evaluateSize,
  LAZY_CHUNK_BUDGET_GZ_BYTES,
  LAZY_CHUNK_FILE,
  MOBILE_INITIAL_TARGET_GZ_BYTES,
  type SizeReport,
} from "./size-gate.ts";

// Built-output gate for true lazy delivery (ADR-0009, CIB-29). Pure: the caller supplies the built manifest and a reader, so the whole
// gate runs on fixture outputs in unit tests and on `.output/chrome-mv3` in scripts/check-built.ts. It fails closed: a missing file,
// a manifest that does not list exactly the lazy chunk as web accessible, a chunk that is not self-contained, a bootstrap that still
// carries chunk code and a budget overrun are all errors. Lint on built output, not a security control.

/**
 * A property name that exists only in the lazy chunk's code (`src/lazy/boot.ts`, `document.caretPositionFromPoint`) and survives
 * minification. It must appear in lazy.js (proves the file is the chunk) and in no content script (proves the chunk is not inlined).
 * If that code is renamed, the unit tests against the real source tree fail.
 */
export const LAZY_ONLY_MARKER = "caretPositionFromPoint";

export interface BuiltFiles {
  /** File content relative to the output dir, or null when the file does not exist. */
  readonly read: (rel: string) => string | null;
  /** Gzip size (level 9) of a file relative to the output dir, or null when missing. */
  readonly gzip: (rel: string) => number | null;
}

export interface BuiltReport {
  readonly ok: boolean;
  readonly bootstrapGz: number;
  readonly lazyGz: number;
  readonly lines: readonly string[];
  readonly errors: readonly string[];
}

const fail = (errors: readonly string[]): BuiltReport => ({ ok: false, bootstrapGz: 0, lazyGz: 0, lines: [], errors });

export function evaluateBuilt(
  manifest: unknown,
  files: BuiltFiles,
  profile: TargetProfileId = "chromium",
  cloudOrigin: string | null = null,
): BuiltReport {
  const errors: string[] = [];
  const lines: string[] = [];
  const shape = contentScriptShapeErrors(manifest);
  if (shape.length > 0) return fail(shape);

  // Manifest lint (WAR required and exact, permissions, content script shape, per-bundle residue and import rules).
  errors.push(
    ...lintManifest(
      manifest,
      (rel) => {
        const src = files.read(rel);
        if (src === null) throw new Error("file not found");
        return src;
      },
      profile,
      cloudOrigin,
    ),
  );

  // The chunk file must exist, be a distinct packaged file, and pass the chunk lint.
  const chunkSrc = files.read(LAZY_CHUNK_FILE);
  if (chunkSrc === null) errors.push(`web accessible lazy chunk is missing from the build: ${LAZY_CHUNK_FILE}`);
  else {
    errors.push(...lintChunk(chunkSrc, LAZY_CHUNK_CALLS).map((e) => `${LAZY_CHUNK_FILE}: ${e}`));
    if (!chunkSrc.includes(LAZY_ONLY_MARKER))
      errors.push(`${LAZY_CHUNK_FILE} does not contain the lazy chunk code (marker ${LAZY_ONLY_MARKER} not found)`);
  }

  // The bootstrap must load the chunk exactly once and must not carry its code. lazy.js must not also run at page load.
  const contentJs = contentScriptFiles(manifest, ["js"]);
  let loads = 0;
  for (const rel of contentJs) {
    const src = files.read(rel);
    if (src === null) continue; // reported by lintManifest and evaluateSize
    loads += lazyImportCount(src);
    if (src.includes(LAZY_ONLY_MARKER))
      errors.push(`${rel} contains lazy chunk code (marker ${LAZY_ONLY_MARKER}): the chunk must not be inlined`);
  }
  if (loads !== 1) errors.push(`the content scripts must load ${LAZY_CHUNK_FILE} exactly once, found ${loads} loads`);
  if (contentScriptFiles(manifest, ["js", "css"]).includes(LAZY_CHUNK_FILE))
    errors.push(`${LAZY_CHUNK_FILE} must not be declared as a content script (it would load at page load)`);

  // Sizes: bootstrap gate unchanged; chunk reported separately and bounded; the 50 KiB combined budget is kept.
  const size: SizeReport = evaluateSize(manifest, files.gzip);
  lines.push(...size.lines.map((l) => `bootstrap ${l}`));
  errors.push(...size.errors);
  const chunk = evaluateChunkSize(files.gzip, size.totalGz);
  lines.push(...chunk.lines.map((l) => `lazy chunk (deferred, not loaded on page load) ${l}`));
  errors.push(...chunk.errors);
  const lazyGz = files.gzip(LAZY_CHUNK_FILE) ?? 0;
  if (lazyGz > LAZY_CHUNK_BUDGET_GZ_BYTES)
    errors.push(`lazy chunk ${lazyGz} B gzip exceeds the ${LAZY_CHUNK_BUDGET_GZ_BYTES} B chunk-only budget`);
  lines.push(
    `initial JS on page load = ${size.totalGz} B gzip (bootstrap budget ${BUDGET_GZ_BYTES} B, mobile target ${MOBILE_INITIAL_TARGET_GZ_BYTES} B)`,
  );
  if (size.totalGz > MOBILE_INITIAL_TARGET_GZ_BYTES)
    errors.push(`initial JS ${size.totalGz} B gzip exceeds the ${MOBILE_INITIAL_TARGET_GZ_BYTES} B mobile target`);

  return { ok: errors.length === 0, bootstrapGz: size.totalGz, lazyGz, lines, errors };
}
