import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const jsonPath = path.join(repoRoot, "docs", "engineering", "language-capability-matrix.json");
const mdPath = path.join(repoRoot, "docs", "engineering", "LANGUAGE-CAPABILITY-MATRIX.md");
const policyPath = path.join(repoRoot, "docs", "discovery", "language-support-policy.md");

interface Row {
  id: string;
  feature: string;
  language: string;
  analyzer: string;
  provider: string;
  browser: string;
  layer: string;
  status: string;
  artifact: string[];
  note: string;
  scenarios?: string[];
}
interface Matrix {
  statuses: string[];
  languages: { id: string; state: string }[];
  rows: Row[];
}
const matrix = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as Matrix;

describe("language capability matrix (CIB-126)", () => {
  it("gives every row the required dimensions and a known status", () => {
    expect(matrix.rows.length).toBeGreaterThan(0);
    for (const r of matrix.rows) {
      for (const k of ["id", "feature", "language", "analyzer", "provider", "browser", "layer", "note"] as const) {
        expect(typeof r[k], `${r.id}.${k}`).toBe("string");
        expect(r[k].length, `${r.id}.${k}`).toBeGreaterThan(0);
      }
      expect(matrix.statuses, r.id).toContain(r.status);
    }
  });
  it("has unique row ids", () => {
    const ids = matrix.rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("lets a row be PASS only with committed artifacts that exist", () => {
    for (const r of matrix.rows) {
      if (r.status !== "PASS") continue;
      expect(r.artifact.length, `${r.id} has no artifact`).toBeGreaterThan(0);
      for (const a of r.artifact) expect(fs.existsSync(path.join(repoRoot, a)), `${r.id}: ${a}`).toBe(true);
    }
  });
  it("makes no support claim: no language state is SUPPORTED", () => {
    for (const l of matrix.languages) expect(l.state, l.id).not.toBe("SUPPORTED");
  });
  it("is mirrored by the reading copy: every row id appears in the markdown", () => {
    const md = fs.readFileSync(mdPath, "utf8");
    for (const r of matrix.rows) expect(md, r.id).toContain(`\`${r.id}\``);
  });

  // Scenario IDs are the stable link between the matrix and the shared golden runner (CIB-126: no duplicated harness, no invented IDs).
  it("names only scenario IDs that exist in the golden runner", () => {
    const runner = fs.readFileSync(path.join(repoRoot, "tools", "chrome-e2e", "golden", "scenarios.mjs"), "utf8");
    const pyHarness = fs.readFileSync(path.join(repoRoot, "tools", "chrome-e2e", "golden", "pyEngine.mjs"), "utf8");
    for (const r of matrix.rows)
      for (const id of r.scenarios ?? [])
        expect(runner.includes(`"${id}"`) || pyHarness.includes(`"${id}"`), `${r.id}: unknown scenario ${id}`).toBe(
          true,
        );
  });

  it("lets a PASS row cite scenarios only if each one is PASS in a cited report artifact", () => {
    for (const r of matrix.rows) {
      if (r.status !== "PASS" || (r.scenarios ?? []).length === 0) continue;
      const statusById = new Map<string, string>();
      for (const a of r.artifact.filter((f) => f.endsWith(".json"))) {
        const report = JSON.parse(fs.readFileSync(path.join(repoRoot, a), "utf8")) as {
          scenarios?: { id: string; status: string }[];
        };
        for (const sc of report.scenarios ?? []) statusById.set(sc.id, sc.status);
      }
      for (const id of r.scenarios ?? []) expect(statusById.get(id), `${r.id}: ${id}`).toBe("PASS");
    }
  });
});

// Exact parity (CIB-126): the reading copy and the policy section 8.2 current-state table must agree with the JSON, in both
// directions. Pure string parsers so the negative cases below can mutate the real text and prove the guard fires.
const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
const section = (text: string, startRe: RegExp, stopRe: RegExp): string[] => {
  const lines = text.split("\n");
  const from = lines.findIndex((l) => startRe.test(l));
  if (from < 0) return [];
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => stopRe.test(l));
  return to < 0 ? rest : rest.slice(0, to);
};
const NAME_TO_ID: Record<string, string> = {
  typescript: "typescript",
  javascript: "javascript",
  python: "python",
  "any other": "other",
  "every other language": "other",
};
const stateWord = (cell: string): string => cell.replace(/[*`]/g, "").split(/[\s(]/)[0] ?? "";

function mdRows(md: string): { id: string; language: string; status: string }[] {
  return section(md, /^## Rows\s*$/, /^## /)
    .filter((l) => /^\| `[^`]+` \|/.test(l))
    .map((l) => {
      const c = cells(l);
      return { id: c[0]?.replace(/`/g, "") ?? "", language: c[1] ?? "", status: (c[5] ?? "").replace(/\*/g, "") };
    });
}
function rowProblems(rows: Row[], md: string): string[] {
  const out: string[] = [];
  const m = mdRows(md);
  for (const [name, ids] of [
    ["json", rows.map((r) => r.id)],
    ["markdown", m.map((r) => r.id)],
  ] as const)
    for (const id of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) out.push(`duplicate ${name} row ${id}`);
  const byId = new Map(m.map((r) => [r.id, r]));
  const jsonIds = new Set(rows.map((r) => r.id));
  for (const r of rows) {
    const x = byId.get(r.id);
    if (x === undefined) out.push(`missing in markdown: ${r.id}`);
    else if (x.status !== r.status) out.push(`status ${r.id}: json ${r.status} vs markdown ${x.status}`);
    else if (x.language !== r.language) out.push(`language ${r.id}: json ${r.language} vs markdown ${x.language}`);
  }
  for (const x of m) if (!jsonIds.has(x.id)) out.push(`extra in markdown: ${x.id}`);
  return out;
}
function languageStates(lines: string[], stateCol: number): Map<string, string> & { dups: string[] } {
  const out = Object.assign(new Map<string, string>(), { dups: [] as string[] });
  for (const l of lines) {
    const c = cells(l);
    const first = (c[0] ?? "").replace(/`.*$/, "").replace(/\(.*$/, "").trim().toLowerCase();
    const id = NAME_TO_ID[first];
    if (id === undefined) continue;
    if (out.has(id)) out.dups.push(id);
    out.set(id, stateWord(c[stateCol] ?? ""));
  }
  return out;
}
const mdLanguageStates = (md: string) => languageStates(section(md, /^## Languages\s*$/, /^## /), 2);
const policyLanguageStates = (policy: string) => languageStates(section(policy, /^\*\*Current states/, /^## /), 2);
function stateProblems(langs: Matrix["languages"], md: string, policy: string): string[] {
  const out: string[] = [];
  const m = mdLanguageStates(md);
  const p = policyLanguageStates(policy);
  const ids = new Set([...langs.map((l) => l.id), ...m.keys(), ...p.keys()]);
  for (const id of ids) {
    const j = langs.find((l) => l.id === id)?.state;
    if (j === undefined || m.get(id) === undefined || p.get(id) === undefined)
      out.push(`language ${id} missing: json ${j} markdown ${m.get(id)} policy ${p.get(id)}`);
    else if (j !== m.get(id) || j !== p.get(id))
      out.push(`state ${id}: json ${j} markdown ${m.get(id)} policy ${p.get(id)}`);
  }
  const jsonIds = langs.map((l) => l.id);
  for (const id of new Set(jsonIds.filter((x, i) => jsonIds.indexOf(x) !== i)))
    out.push(`duplicate json language ${id}`);
  for (const id of m.dups) out.push(`duplicate markdown language ${id}`);
  for (const id of p.dups) out.push(`duplicate policy language ${id}`);
  return out;
}

describe("language capability matrix parity (CIB-126)", () => {
  const md = fs.readFileSync(mdPath, "utf8");
  const policy = fs.readFileSync(policyPath, "utf8");
  const swapLine = (text: string, lineRe: RegExp, from: string, to: string): string =>
    text
      .split("\n")
      .map((l) => (lineRe.test(l) ? l.replace(from, to) : l))
      .join("\n");

  it("parses every row and all four language states from the committed documents", () => {
    expect(mdRows(md).length).toBe(matrix.rows.length);
    expect([...mdLanguageStates(md).keys()].sort()).toEqual(["javascript", "other", "python", "typescript"]);
    expect([...policyLanguageStates(policy).keys()].sort()).toEqual(["javascript", "other", "python", "typescript"]);
  });
  it("positive: JSON rows and markdown rows agree on id, language and status in both directions", () => {
    expect(rowProblems(matrix.rows, md)).toEqual([]);
  });
  it("positive: JSON, reading copy and policy section 8.2 agree on every language state", () => {
    expect(stateProblems(matrix.languages, md, policy)).toEqual([]);
  });
  it("negative: PY-JOURNEY-CHROME flipped NOT_RUN to PASS in the markdown is caught", () => {
    const bad = swapLine(md, /^\| `PY-JOURNEY-CHROME` \|/, "**NOT_RUN**", "**PASS**");
    expect(bad).not.toBe(md);
    expect(rowProblems(matrix.rows, bad)).toEqual(["status PY-JOURNEY-CHROME: json NOT_RUN vs markdown PASS"]);
  });
  it("negative: a JSON status change that the markdown does not mirror is caught", () => {
    const rows = matrix.rows.map((r) => (r.id === "PY-FIREFOX" ? { ...r, status: "PASS" } : r));
    expect(rowProblems(rows, md)).toEqual(["status PY-FIREFOX: json PASS vs markdown NOT_VERIFIED"]);
  });
  it("negative: a row only in the markdown, a row only in the JSON, and a language mismatch are caught", () => {
    const extra = `${md}\n`.replace(
      /(\| `ANY-SAFARI` \|[^\n]*\n)/,
      "$1| `NEW-ROW` | python | x | any | any | **NOT_RUN** | none |\n",
    );
    expect(rowProblems(matrix.rows, extra)).toEqual(["extra in markdown: NEW-ROW"]);
    expect(rowProblems([...matrix.rows, { ...(matrix.rows[0] as Row), id: "ONLY-JSON" }], md)).toEqual([
      "missing in markdown: ONLY-JSON",
    ]);
    const wrongLang = swapLine(md, /^\| `PY-FIREFOX` \|/, "| python |", "| typescript |");
    expect(rowProblems(matrix.rows, wrongLang)).toEqual(["language PY-FIREFOX: json python vs markdown typescript"]);
  });
  it("negative: duplicate row ids in the markdown or in the JSON are caught", () => {
    const line = md.split("\n").find((l) => l.startsWith("| `JS-ALL` |")) ?? "";
    expect(line).not.toBe("");
    expect(rowProblems(matrix.rows, md.replace(line, `${line}\n${line}`))).toEqual(["duplicate markdown row JS-ALL"]);
    expect(rowProblems([...matrix.rows, { ...(matrix.rows[0] as Row) }], md)).toEqual([
      `duplicate json row ${(matrix.rows[0] as Row).id}`,
    ]);
  });
  it("negative: python EXPERIMENTAL changed to ROUTED in the JSON is caught against the markdown and policy", () => {
    const langs = matrix.languages.map((l) => (l.id === "python" ? { ...l, state: "ROUTED" } : l));
    expect(stateProblems(langs, md, policy)).toEqual([
      "state python: json ROUTED markdown EXPERIMENTAL policy EXPERIMENTAL",
    ]);
  });
  it("negative: a language state edited in only the reading copy or only the policy is caught", () => {
    const mdBad = swapLine(md, /^\| Python \|/, "EXPERIMENTAL", "ROUTED");
    expect(stateProblems(matrix.languages, mdBad, policy)).toEqual([
      "state python: json EXPERIMENTAL markdown ROUTED policy EXPERIMENTAL",
    ]);
    const polBad = swapLine(policy, /^\| Python \(/, "| EXPERIMENTAL |", "| ROUTED |");
    expect(polBad).not.toBe(policy);
    expect(stateProblems(matrix.languages, md, polBad)).toEqual([
      "state python: json EXPERIMENTAL markdown EXPERIMENTAL policy ROUTED",
    ]);
  });
  it("negative: a missing or duplicated language line is caught", () => {
    const mdNoJs = md
      .split("\n")
      .filter((l) => !l.startsWith("| JavaScript |"))
      .join("\n");
    expect(stateProblems(matrix.languages, mdNoJs, policy).join()).toContain("language javascript missing");
    const dupLine = md.split("\n").find((l) => l.startsWith("| Python |")) ?? "";
    expect(dupLine).not.toBe("");
    expect(stateProblems(matrix.languages, md.replace(dupLine, `${dupLine}\n${dupLine}`), policy)).toEqual([
      "duplicate markdown language python",
    ]);
    expect(
      stateProblems([...matrix.languages, matrix.languages[0] as Matrix["languages"][number]], md, policy),
    ).toEqual([`duplicate json language ${(matrix.languages[0] as Matrix["languages"][number]).id}`]);
  });
});
