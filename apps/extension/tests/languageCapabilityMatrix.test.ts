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
// directions. Pure string parsers read the whole table bodies (only the header and separator rows are skipped), so an unknown,
// malformed or duplicated row is surfaced as a problem instead of being dropped. The negative cases mutate the real text.
const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
const isSeparator = (c: string[]): boolean => c.length > 0 && c.every((x) => /^:?-{3,}:?$/.test(x));

/**
 * Lines of the first table after the first line matching `startRe`: the first non-blank line is the header, the next line must be
 * the separator (checked by bodyRows), and every following line up to a blank line or heading is a body row, with or without
 * outer pipes (GitHub Markdown renders such a line as a row), so a pipe-less trailing line is surfaced instead of ending the table.
 */
function tableAfter(lines: string[], startRe: RegExp): string[] | undefined {
  const from = lines.findIndex((l) => startRe.test(l));
  if (from < 0) return undefined;
  const rest = lines.slice(from + 1);
  const first = rest.findIndex((l) => l.trim() !== "");
  if (first < 0 || /^#{1,6} /.test(rest[first] as string) || !(rest[first] as string).includes("|")) return undefined;
  const out: string[] = [];
  for (const l of rest.slice(first)) {
    if (l.trim() === "" || /^#{1,6} /.test(l)) break;
    out.push(l);
  }
  return out;
}
/** Header and body rows of a table: the separator must follow the header immediately; every other row is kept for checking. */
function bodyRows(table: string[] | undefined, headerFirstCell: string): { header: boolean; body: string[][] } {
  if (table === undefined) return { header: false, body: [] };
  const rows = table.map(cells);
  const header = rows[0]?.[0] === headerFirstCell && rows[1] !== undefined && isSeparator(rows[1]);
  return { header, body: header ? rows.slice(2) : [] };
}

type MdRow = { id: string; language: string; status: string };
function mdRowTable(md: string): { rows: MdRow[]; problems: string[] } {
  const problems: string[] = [];
  const { header, body } = bodyRows(tableAfter(md.split("\n"), /^## Rows\s*$/), "Row id");
  if (!header) problems.push("markdown rows table or its header is missing");
  const rows: MdRow[] = [];
  for (const c of body) {
    const m = /^`([A-Z0-9][A-Z0-9-]*)`$/.exec(c[0] ?? "");
    if (c.length !== 7 || m === null) {
      problems.push(`malformed markdown row: ${c.join(" | ")}`);
      continue;
    }
    rows.push({ id: m[1] as string, language: c[1] as string, status: (c[5] as string).replace(/\*/g, "") });
  }
  return { rows, problems };
}
function rowProblems(rows: Row[], md: string): string[] {
  const parsed = mdRowTable(md);
  const out = [...parsed.problems];
  const m = parsed.rows;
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

const NAME_TO_ID: Record<string, string> = {
  typescript: "typescript",
  javascript: "javascript",
  python: "python",
  "any other": "other",
  "every other language": "other",
};
const stateWord = (cell: string): string => cell.replace(/[*`]/g, "").split(/[\s(]/)[0] ?? "";
/** Every body row must name a known language and carry the exact cell count; unknown or malformed rows are problems. */
function languageStates(
  table: string[] | undefined,
  where: string,
  cellCount: number,
): { states: Map<string, string>; problems: string[] } {
  const states = new Map<string, string>();
  const problems: string[] = [];
  const { header, body } = bodyRows(table, "Language");
  if (!header) problems.push(`${where}: language table or its header is missing`);
  for (const c of body) {
    const name = (c[0] ?? "").replace(/\(.*$/, "").trim().toLowerCase();
    const id = NAME_TO_ID[name];
    if (c.length !== cellCount || id === undefined) {
      problems.push(`${where}: unknown or malformed language row: ${c.join(" | ")}`);
      continue;
    }
    if (states.has(id)) problems.push(`${where}: duplicate language ${id}`);
    states.set(id, stateWord(c[2] as string));
  }
  return { states, problems };
}
const mdLanguages = (md: string) => languageStates(tableAfter(md.split("\n"), /^## Languages\s*$/), "markdown", 3);
/** Policy section 8.2: the "Current states" table inside "### 8.2 States", never a table from another section. */
function policyLanguages(policy: string) {
  const lines = policy.split("\n");
  const from = lines.findIndex((l) => /^### 8\.2 States\s*$/.test(l));
  const rest = from < 0 ? [] : lines.slice(from + 1);
  const end = rest.findIndex((l) => /^#{1,3} /.test(l));
  const sec = end < 0 ? rest : rest.slice(0, end);
  const r = languageStates(tableAfter(sec, /^\*\*Current states/), "policy 8.2", 4);
  if (from < 0) r.problems.push("policy 8.2: section '### 8.2 States' is missing");
  return r;
}
function stateProblems(langs: Matrix["languages"], md: string, policy: string): string[] {
  const m = mdLanguages(md);
  const p = policyLanguages(policy);
  const out = [...m.problems, ...p.problems];
  const ids = new Set([...langs.map((l) => l.id), ...m.states.keys(), ...p.states.keys()]);
  for (const id of ids) {
    const j = langs.find((l) => l.id === id)?.state;
    const ms = m.states.get(id);
    const ps = p.states.get(id);
    if (j === undefined || ms === undefined || ps === undefined)
      out.push(`language ${id} missing: json ${j} markdown ${ms} policy ${ps}`);
    else if (j !== ms || j !== ps) out.push(`state ${id}: json ${j} markdown ${ms} policy ${ps}`);
  }
  const jsonIds = langs.map((l) => l.id);
  for (const id of new Set(jsonIds.filter((x, i) => jsonIds.indexOf(x) !== i)))
    out.push(`duplicate json language ${id}`);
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
  const afterLine = (text: string, lineRe: RegExp, add: string): string =>
    text
      .split("\n")
      .flatMap((l) => (lineRe.test(l) ? [l, add] : [l]))
      .join("\n");
  const lineOf = (text: string, re: RegExp): string => text.split("\n").find((l) => re.test(l)) ?? "";

  it("parses every row and all four language states from the committed documents", () => {
    expect(mdRowTable(md).rows.length).toBe(matrix.rows.length);
    for (const r of [mdLanguages(md), policyLanguages(policy)]) {
      expect(r.problems).toEqual([]);
      expect([...r.states.keys()].sort()).toEqual(["javascript", "other", "python", "typescript"]);
    }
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
    const extra = afterLine(md, /^\| `ANY-SAFARI` \|/, "| `NEW-ROW` | python | x | any | any | **NOT_RUN** | none |");
    expect(rowProblems(matrix.rows, extra)).toEqual(["extra in markdown: NEW-ROW"]);
    expect(rowProblems([...matrix.rows, { ...(matrix.rows[0] as Row), id: "ONLY-JSON" }], md)).toEqual([
      "missing in markdown: ONLY-JSON",
    ]);
    const wrongLang = swapLine(md, /^\| `PY-FIREFOX` \|/, "| python |", "| typescript |");
    expect(rowProblems(matrix.rows, wrongLang)).toEqual(["language PY-FIREFOX: json python vs markdown typescript"]);
  });
  it("negative: a row without backticks or with odd spacing is surfaced, not dropped", () => {
    for (const row of [
      "| NEW-ROW | python | x | any | any | **PASS** | none |",
      "|`NEW-ROW`|python|x|any|any|**PASS**|none|",
      "| `NEW-ROW` | python | x | any | **PASS** |",
      "| `new-row` | python | x | any | any | **PASS** | none |",
    ]) {
      const bad = afterLine(md, /^\| `ANY-SAFARI` \|/, row);
      const problems = rowProblems(matrix.rows, bad);
      const spaced = row.startsWith("|`NEW-ROW`");
      expect(problems, row).toEqual(
        spaced ? ["extra in markdown: NEW-ROW"] : [`malformed markdown row: ${cells(row).join(" | ")}`],
      );
    }
    const dupNoTicks = afterLine(md, /^\| `JS-ALL` \|/, lineOf(md, /^\| `JS-ALL` \|/).replace(/`/g, ""));
    expect(rowProblems(matrix.rows, dupNoTicks)).toHaveLength(1);
    expect(rowProblems(matrix.rows, dupNoTicks)[0]).toContain("malformed markdown row: JS-ALL");
  });
  it("negative: duplicate row ids in the markdown or in the JSON are caught", () => {
    const line = lineOf(md, /^\| `JS-ALL` \|/);
    expect(line).not.toBe("");
    expect(rowProblems(matrix.rows, md.replace(line, `${line}\n${line}`))).toEqual(["duplicate markdown row JS-ALL"]);
    expect(rowProblems([...matrix.rows, { ...(matrix.rows[0] as Row) }], md)).toEqual([
      `duplicate json row ${(matrix.rows[0] as Row).id}`,
    ]);
  });
  it("negative: a missing table header or table is surfaced", () => {
    expect(rowProblems(matrix.rows, md.replace("| Row id |", "| Id |"))[0]).toBe(
      "markdown rows table or its header is missing",
    );
    expect(stateProblems(matrix.languages, md, policy.replace("### 8.2 States", "### 8.2 Stages"))).toContain(
      "policy 8.2: section '### 8.2 States' is missing",
    );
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
  it("negative: an unknown language row (for example Rust ROUTED) in either table is surfaced", () => {
    const mdRust = afterLine(md, /^\| Any other \|/, "| Rust | none | ROUTED |");
    expect(stateProblems(matrix.languages, mdRust, policy)).toEqual([
      "markdown: unknown or malformed language row: Rust | none | ROUTED",
    ]);
    const polRust = afterLine(policy, /^\| Every other language \|/, "| Rust (`.rs`) | none | ROUTED | x |");
    expect(polRust).not.toBe(policy);
    expect(stateProblems(matrix.languages, md, polRust)).toEqual([
      "policy 8.2: unknown or malformed language row: Rust (`.rs`) | none | ROUTED | x",
    ]);
    const polShort = afterLine(policy, /^\| Every other language \|/, "| Rust | none | ROUTED |");
    expect(stateProblems(matrix.languages, md, polShort)[0]).toContain("policy 8.2: unknown or malformed language row");
  });
  it("negative: a missing or duplicated language line is caught in both tables", () => {
    const mdNoJs = md
      .split("\n")
      .filter((l) => !l.startsWith("| JavaScript |"))
      .join("\n");
    expect(stateProblems(matrix.languages, mdNoJs, policy).join()).toContain("language javascript missing");
    const mdDup = lineOf(md, /^\| Python \|/);
    expect(mdDup).not.toBe("");
    expect(stateProblems(matrix.languages, md.replace(mdDup, `${mdDup}\n${mdDup}`), policy)).toEqual([
      "markdown: duplicate language python",
    ]);
    const polDup = lineOf(policy, /^\| Python \(/);
    expect(stateProblems(matrix.languages, md, policy.replace(polDup, `${polDup}\n${polDup}`))).toEqual([
      "policy 8.2: duplicate language python",
    ]);
    expect(
      stateProblems([...matrix.languages, matrix.languages[0] as Matrix["languages"][number]], md, policy),
    ).toEqual([`duplicate json language ${(matrix.languages[0] as Matrix["languages"][number]).id}`]);
  });
  it("negative: a pipe-less or trailing row below either table is surfaced, not ignored", () => {
    const mdRust = afterLine(md, /^\| Any other \|/, "Rust | none | ROUTED");
    expect(mdRust).not.toBe(md);
    expect(stateProblems(matrix.languages, mdRust, policy)).toEqual([
      "markdown: unknown or malformed language row: Rust | none | ROUTED",
    ]);
    const polRust = afterLine(policy, /^\| Every other language \|/, "Rust | none | ROUTED | x");
    expect(polRust).not.toBe(policy);
    expect(stateProblems(matrix.languages, md, polRust)).toEqual([
      "policy 8.2: unknown or malformed language row: Rust | none | ROUTED | x",
    ]);
    const trailing = afterLine(
      md,
      /^\| `ANY-PERF-PRIVACY-MATRIX` \|/,
      "NEW-ROW | python | x | any | any | **PASS** | none",
    );
    expect(trailing).not.toBe(md);
    expect(rowProblems(matrix.rows, trailing)).toEqual([
      "malformed markdown row: NEW-ROW | python | x | any | any | **PASS** | none",
    ]);
    const perf = lineOf(md, /^\| `ANY-PERF-PRIVACY-MATRIX` \|/).replace(/^\| /, "");
    expect(rowProblems(matrix.rows, afterLine(md, /^\| `ANY-PERF-PRIVACY-MATRIX` \|/, perf))).toEqual([
      "duplicate markdown row ANY-PERF-PRIVACY-MATRIX",
    ]);
  });
  it("negative: a table without the separator right after its header is not accepted", () => {
    const noSepMd = md
      .split("\n")
      .filter((l, i, all) => !(isSeparator(cells(l)) && (all[i - 1] ?? "").startsWith("| Row id |")))
      .join("\n");
    expect(noSepMd).not.toBe(md);
    expect(rowProblems(matrix.rows, noSepMd)[0]).toBe("markdown rows table or its header is missing");
    const noSepPolicy = policy
      .split("\n")
      .filter(
        (l, i, all) =>
          !(isSeparator(cells(l)) && (all[i - 1] ?? "").startsWith("| Language | Analyzer | State | Note")),
      )
      .join("\n");
    expect(noSepPolicy).not.toBe(policy);
    expect(stateProblems(matrix.languages, md, noSepPolicy)).toContain(
      "policy 8.2: language table or its header is missing",
    );
  });
  it("binds the policy check to section 8.2: a Current states table elsewhere is not read", () => {
    const moved = policy.replace("**Current states", "**Other table");
    expect(stateProblems(matrix.languages, md, moved)).toContain("policy 8.2: language table or its header is missing");
  });
});
