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
 * Chunk-only budget for the single deferred lazy chunk (Option A, ADR-0009 "Decision (2026-12-06, CIB-77)", founder decision P4-1).
 * Method: measured composed chunk 15369 B gzip (hosted CI, inert stubs) x 1.15, rounded up to a multiple of 256 B = 17920 B.
 * Raised to 18432 B (72 x 256 B, 18 KiB) by founder decision 2026-12-07 for the live-journey fixes and the partial-index
 * slice (ADR-0009 note), then raised to 20480 B (80 x 256 B, 20 KiB) by founder decision 2026-12-07 whole-scope. The bootstrap (5 KiB)
 * and the 50 KiB bootstrap + chunk bounds are unchanged. Raising it again needs an ADR-0009 note.
 */
export const LAZY_CHUNK_BUDGET_GZ_BYTES = 20480;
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

// Offscreen document (CIB-28): the TypeScript compiler plus the packed lib files, loaded only inside the offscreen document, never on a
// page. NOT the content-script or mobile budget (both above are unchanged): this one bounds what the extension package ships for the
// analyzer. Set from the first measured CI build (PR for CIB-28, offscreen bundle = 3,986,456 B raw, 1,326,964 B gzip, minified, with
// the 100 or so lib files packed) with about 20% headroom. Raising it needs a note in ADR-0006 (package size).
export const OFFSCREEN_BUDGET_GZ_BYTES = 1_600_000;
export const OFFSCREEN_BUDGET_RAW_BYTES = 4_800_000;

export interface ScriptSize {
  readonly path: string;
  readonly raw: number;
  readonly gz: number;
}

/** Budget check over every script the offscreen document loads. Fails closed: no script at all is an error. */
export function evaluateOffscreenSize(
  scripts: readonly ScriptSize[],
  budgetGz = OFFSCREEN_BUDGET_GZ_BYTES,
  budgetRaw = OFFSCREEN_BUDGET_RAW_BYTES,
): SizeReport {
  if (scripts.length === 0)
    return {
      ok: false,
      totalGz: 0,
      lines: [],
      errors: ["the offscreen document loads no script that could be measured"],
    };
  const raw = scripts.reduce((n, s) => n + s.raw, 0);
  const gz = scripts.reduce((n, s) => n + s.gz, 0);
  const errors: string[] = [];
  if (gz > budgetGz) errors.push(`offscreen scripts ${gz} B gzip exceed the ${budgetGz} B budget`);
  if (raw > budgetRaw) errors.push(`offscreen scripts ${raw} B raw exceed the ${budgetRaw} B budget`);
  const lines = [
    ...scripts.map((s) => `${s.path} = ${s.raw} B raw, ${s.gz} B gzip`),
    `offscreen total = ${raw} B raw (budget ${budgetRaw} B), ${gz} B gzip (budget ${budgetGz} B)`,
  ];
  return { ok: errors.length === 0, totalGz: gz, lines, errors };
}
