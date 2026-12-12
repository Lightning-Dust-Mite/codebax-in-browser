// Ground-truth scorer for find-usages (references) and hover (CIB-12, CIB-103).
//
// Independence rule: this module compares an analyzer's answers to frozen labels and does nothing else. It never imports or runs
// an analyzer (no TypeScript compiler API, no extension indexer), and it never derives an expected answer from one. The labels are
// hand-authored in tests/fixtures/ground-truth/labels.json with a provenance entry per label (provenance.json). An adapter that
// runs an analyzer lives outside this file and only hands the answers here.
//
// Positions: 1-based line, 0-based UTF-16 column (the transport convention of ADR-0004). Labels carry token locators, never columns.
import fs from "node:fs";
import path from "node:path";

export type Locator = { file: string; line: number; token: string; nth: number };
export type Position = { file: string; line: number; col: number };

export type ReferencesLabel = {
  id: string;
  kind: "references";
  project: string;
  declaration: Locator;
  required: Locator[];
  neutral: Locator[];
};
export type HoverExpect = { any_of: string[] } | { abstain: true } | { neutral: true };
export type HoverLabel = { id: string; kind: "hover"; project: string; at: Locator; expect: HoverExpect };
export type Label = ReferencesLabel | HoverLabel;

export type ProvenanceEntry = {
  label_id: string;
  kind: "references" | "hover";
  basis: string;
  spec_refs: string[];
  repo_policy_refs: string[];
};
export type Provenance = {
  author: string;
  date: string;
  independence: { derived_from_analyzer: boolean; authored_before_any_analyzer_run: boolean; statement: string };
  entries: Record<string, ProvenanceEntry>;
};

export type Verdict = "PASS" | "FAIL" | "NEUTRAL";
export type CaseResult = {
  id: string;
  kind: "references" | "hover";
  verdict: Verdict;
  /** Required usages the analyzer did not return, as `file:line:col`. */
  missing?: string[];
  /** Returned positions that are neither required nor neutral (the declaration site counts as one), as `file:line:col`. */
  unexpected?: string[];
  expected?: string;
  actual?: string | null;
};

const WORD = "\\p{L}\\p{N}_$";
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** UTF-16 column of the nth whole-identifier occurrence of `loc.token` on `loc.line` of `text`. Throws when the locator does not resolve. */
export function resolveLocator(text: string, loc: Locator): Position {
  const src = text.split("\n")[loc.line - 1];
  if (src === undefined) throw new Error(`no line ${loc.line} in ${loc.file}`);
  const re = new RegExp(`(?<![${WORD}])${esc(loc.token)}(?![${WORD}])`, "gu");
  const hit = [...src.matchAll(re)][loc.nth];
  if (hit === undefined) throw new Error(`no occurrence ${loc.nth} of ${loc.token} on ${loc.file}:${loc.line}`);
  return { file: loc.file, line: loc.line, col: hit.index };
}

export const keyOf = (p: Position): string => `${p.file}:${p.line}:${p.col}`;

export type Sources = Readonly<Record<string, string>>;

function at(sources: Sources, loc: Locator): Position {
  const text = sources[loc.file];
  if (text === undefined) throw new Error(`label names unknown file ${loc.file}`);
  return resolveLocator(text, loc);
}

/** Pass when every required usage is returned and nothing outside required + neutral is returned. `null` means "no answer". */
export function scoreReferences(
  label: ReferencesLabel,
  answer: readonly Position[] | null,
  sources: Sources,
): CaseResult {
  const required = new Set(label.required.map((l) => keyOf(at(sources, l))));
  const neutral = new Set(label.neutral.map((l) => keyOf(at(sources, l))));
  const got = new Set((answer ?? []).map(keyOf));
  const missing = [...required].filter((k) => !got.has(k)).sort();
  const unexpected = [...got].filter((k) => !required.has(k) && !neutral.has(k)).sort();
  return {
    id: label.id,
    kind: "references",
    verdict: missing.length === 0 && unexpected.length === 0 ? "PASS" : "FAIL",
    missing,
    unexpected,
  };
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

/** `answer === null` is an abstention. Whitespace is normalised on both sides; nothing else is. */
export function scoreHover(label: HoverLabel, answer: string | null): CaseResult {
  const base = { id: label.id, kind: "hover" as const, actual: answer };
  const e = label.expect;
  if ("neutral" in e) return { ...base, verdict: "NEUTRAL", expected: "neutral (either outcome allowed)" };
  if ("abstain" in e) return { ...base, verdict: answer === null ? "PASS" : "FAIL", expected: "abstain" };
  const ok = answer !== null && e.any_of.map(norm).includes(norm(answer));
  return { ...base, verdict: ok ? "PASS" : "FAIL", expected: e.any_of.join(" | ") };
}

const ANALYZER_WORDS = /\b(analy[sz]er|tsserver|language service|compiler api|indexer|quick ?info)\b/i;

/** Structural checks on the label set. Returns problems; empty means the set is well formed and every label has independent provenance. */
export function validateLabels(
  labels: readonly Label[],
  prov: Provenance,
  sourcesOf: (project: string) => Sources,
): string[] {
  const problems: string[] = [];
  if (prov.independence.derived_from_analyzer !== false)
    problems.push("provenance: derived_from_analyzer must be false");
  if (prov.independence.authored_before_any_analyzer_run !== true)
    problems.push("provenance: authored_before_any_analyzer_run must be true");
  if (prov.author.trim() === "" || prov.date.trim() === "") problems.push("provenance: author and date are required");
  const seen = new Set<string>();
  for (const l of labels) {
    if (seen.has(l.id)) problems.push(`${l.id}: duplicate id`);
    seen.add(l.id);
    const p = prov.entries[l.id];
    if (p === undefined) {
      problems.push(`${l.id}: no provenance entry`);
      continue;
    }
    if (p.kind !== l.kind) problems.push(`${l.id}: provenance kind ${p.kind} differs from label kind ${l.kind}`);
    if (p.basis.trim() === "") problems.push(`${l.id}: empty basis`);
    if (ANALYZER_WORDS.test(p.basis)) problems.push(`${l.id}: basis names an analyzer, labels must not rest on one`);
    if (p.spec_refs.length === 0 && p.repo_policy_refs.length === 0)
      problems.push(`${l.id}: no spec or policy reference`);
    try {
      const sources = sourcesOf(l.project);
      if (l.kind === "references") {
        const locs = [l.declaration, ...l.required, ...l.neutral];
        for (const loc of locs) at(sources, loc);
        const keys = [...l.required, ...l.neutral].map((x) => keyOf(at(sources, x)));
        if (new Set(keys).size !== keys.length) problems.push(`${l.id}: a position is listed twice`);
        const decl = keyOf(at(sources, l.declaration));
        if (keys.includes(decl)) problems.push(`${l.id}: the declaration site is listed as a usage`);
        if (l.required.length === 0) problems.push(`${l.id}: no required usage`);
      } else {
        at(sources, l.at);
        if ("any_of" in l.expect && l.expect.any_of.length === 0) problems.push(`${l.id}: empty any_of`);
      }
    } catch (e) {
      problems.push(`${l.id}: ${(e as Error).message}`);
    }
  }
  for (const id of Object.keys(prov.entries)) if (!seen.has(id)) problems.push(`${id}: provenance without a label`);
  return problems;
}

export type Summary = {
  total: number;
  pass: number;
  fail: number;
  neutral: number;
  byKind: Record<string, { pass: number; fail: number; neutral: number }>;
};

export function summarize(results: readonly CaseResult[]): Summary {
  const s: Summary = { total: results.length, pass: 0, fail: 0, neutral: 0, byKind: {} };
  for (const r of results) {
    const k = s.byKind[r.kind] ?? { pass: 0, fail: 0, neutral: 0 };
    s.byKind[r.kind] = k;
    if (r.verdict === "PASS") {
      s.pass++;
      k.pass++;
    } else if (r.verdict === "FAIL") {
      s.fail++;
      k.fail++;
    } else {
      s.neutral++;
      k.neutral++;
    }
  }
  return s;
}

export type GroundTruth = { labels: Label[]; provenance: Provenance; sourcesOf: (project: string) => Sources };

/** Reads `<root>/labels.json`, `<root>/provenance.json` and the fixture projects under `<root>/ts/<project>/`. */
export function loadGroundTruth(root: string): GroundTruth {
  const labels = (JSON.parse(fs.readFileSync(path.join(root, "labels.json"), "utf8")) as { labels: Label[] }).labels;
  const provenance = JSON.parse(fs.readFileSync(path.join(root, "provenance.json"), "utf8")) as Provenance;
  const cache = new Map<string, Sources>();
  const sourcesOf = (project: string): Sources => {
    const hit = cache.get(project);
    if (hit !== undefined) return hit;
    const dir = path.join(root, "ts", project);
    const out: Record<string, string> = {};
    for (const f of fs.readdirSync(dir).sort()) out[f] = fs.readFileSync(path.join(dir, f), "utf8");
    cache.set(project, out);
    return out;
  };
  return { labels, provenance, sourcesOf };
}
