// Budget gate (ADR-0002): the always-loaded content script must stay <= 5 KB gzip. Fail-closed: it sums every file the BUILT
// MANIFEST declares for content scripts (js and css) and fails if none are declared or one is missing.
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
