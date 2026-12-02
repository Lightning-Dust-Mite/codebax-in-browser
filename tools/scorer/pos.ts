// Pure helpers shared by ts_eval.ts (importable without TypeScript installed, unit-tested in pos.test.ts).
// Scorer columns are Unicode code points; the TypeScript API uses UTF-16 offsets.
export const cpCol = (text: string, u16: number): number => [...text.slice(0, u16)].length;
export const u16Col = (text: string, cp: number): number => [...text].slice(0, cp).join("").length;
export const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Same word-boundary rule as score.py's resolve(): Unicode letters, digits, underscore and $.
export function tokenColumns(text: string, token: string): number[] {
  const re = new RegExp(`(?<![\\p{L}\\p{N}_$])${esc(token)}(?![\\p{L}\\p{N}_$])`, "gu");
  return [...text.matchAll(re)].map((m) => cpCol(text, m.index));
}
// Dedupe identical candidate locations but keep every distinct one (no free 'ambiguous').
export function candidates(locations: readonly string[]): string | string[] | null {
  const uniq = [...new Set(locations)];
  const first = uniq[0];
  if (first === undefined) return null;
  return uniq.length === 1 ? first : uniq;
}

/** Split `file:line:col`; the file part may itself contain colons. */
export function parseOccurrence(occ: string): { file: string; line: number; col: number } {
  const m = /^(.*):(\d+):(\d+)$/.exec(occ);
  if (m?.[1] === undefined || m[2] === undefined || m[3] === undefined) throw new Error(`bad occurrence ${occ}`);
  return { file: m[1], line: Number(m[2]), col: Number(m[3]) };
}
