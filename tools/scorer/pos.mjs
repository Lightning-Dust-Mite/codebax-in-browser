// Pure helpers shared by ts_eval.mjs (importable without TypeScript installed, unit-tested in pos.test.mjs).
// Scorer columns are Unicode code points; the TypeScript API uses UTF-16 offsets.
export const cpCol = (text, u16) => [...text.slice(0, u16)].length;
export const u16Col = (text, cp) => [...text].slice(0, cp).join("").length;
export const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Same word-boundary rule as score.py's resolve(): Unicode letters, digits, underscore and $.
export function tokenColumns(text, token) {
  const re = new RegExp("(?<![\\p{L}\\p{N}_$])" + esc(token) + "(?![\\p{L}\\p{N}_$])", "gu");
  return [...text.matchAll(re)].map((m) => cpCol(text, m.index));
}
// Dedupe identical candidate locations but keep every distinct one (no free 'ambiguous').
export function candidates(locations) {
  const uniq = [...new Set(locations)];
  return !uniq.length ? null : uniq.length === 1 ? uniq[0] : uniq;
}
