// Budget gates (ADR-0002 decision 1). Bootstrap: the always-loaded content script must stay <= 5 KB gzip. Fail-closed: it sums
// every file the BUILT MANIFEST declares for content scripts (js and css) and fails if none are declared or one is missing.
// Lazy chunk: ADR-0002 says "lazy chunk (<=50 KB gz total)", which can mean the chunk alone or bootstrap + chunk. We enforce the
// stricter reading, bootstrap + chunk <= 50 KiB (KiB, like the 5 * 1024 bootstrap budget), which also bounds the chunk alone.
import { contentScriptFiles, contentScriptShapeErrors } from "./manifest-lint.ts";

export const BUDGET_GZ_BYTES = 5 * 1024;

export interface SizeReport {
  readonly ok: boolean;
  readonly totalGz: number;
  readonly lines: readonly string[];
  readonly errors: readonly string[];
}

/** `gzipSize` returns the gzip size, or null when the file is missing. */
export function evaluateSize(
  manifest: unknown,
  gzipSize: (rel: string) => number | null,
  budget = BUDGET_GZ_BYTES,
): SizeReport {
  const shape = contentScriptShapeErrors(manifest);
  if (shape.length > 0) return { ok: false, totalGz: 0, lines: [], errors: shape };
  const declared = contentScriptFiles(manifest, ["js", "css"]);
  if (declared.length === 0)
    return { ok: false, totalGz: 0, lines: [], errors: ["the built manifest declares no content script files"] };
  const errors: string[] = [];
  const lines: string[] = [];
  let total = 0;
  for (const rel of declared) {
    const gz = gzipSize(rel);
    if (gz === null) {
      errors.push(`declared content script file is missing: ${rel}`);
      continue;
    }
    total += gz;
    lines.push(`${rel} = ${gz} B gzip`);
  }
  if (errors.length === 0 && total > budget)
    errors.push(`content scripts ${total} B gzip exceed the ${budget} B budget`);
  return { ok: errors.length === 0, totalGz: total, lines, errors };
}

// Delivery is truly lazy since ADR-0009 (CIB-29): lazy.js is a separate web-accessible file loaded after user intent, so the bootstrap
// budget above counts only the bytes shipped on page load, and the chunk is gated here, separately.
export const LAZY_CHUNK_FILE = "lazy.js";
export const CHUNK_BUDGET_GZ_BYTES = 50 * 1024;
/**
 * Chunk-only budget, set from the measured CI build (CIB-29, run on PR #103: lazy.js = 1656 B gzip) with about 2.5x headroom, so
 * ordinary growth (the lookup transport, more DOM handling) fits and a stray dependency does not. Raising it needs an ADR-0009 note.
 */
export const LAZY_CHUNK_BUDGET_GZ_BYTES = 4 * 1024;
/** Mobile initial-JS target (ADR-0002/0009): the bytes delivered on page load, i.e. the bootstrap. Gated here because the 5 KiB bootstrap gate already implies it. */
export const MOBILE_INITIAL_TARGET_GZ_BYTES = 30 * 1024;

/**
 * The separately built lazy chunk artifact (`entrypoints/lazy.ts` -> `lazy.js`, web accessible, not a content script). Required: a missing
 * file fails the gate. `bootstrapGz` is the bootstrap's gzip size from `evaluateSize`.
 */
export function evaluateChunkSize(
  gzipSize: (rel: string) => number | null,
  bootstrapGz: number,
  budget = CHUNK_BUDGET_GZ_BYTES,
): SizeReport {
  const gz = gzipSize(LAZY_CHUNK_FILE);
  if (gz === null)
    return { ok: false, totalGz: 0, lines: [], errors: [`lazy chunk artifact is missing: ${LAZY_CHUNK_FILE}`] };
  const total = bootstrapGz + gz;
  const errors =
    total > budget ? [`bootstrap ${bootstrapGz} B + lazy chunk ${gz} B gzip exceed the ${budget} B budget`] : [];
  return { ok: errors.length === 0, totalGz: total, lines: [`${LAZY_CHUNK_FILE} = ${gz} B gzip`], errors };
}
