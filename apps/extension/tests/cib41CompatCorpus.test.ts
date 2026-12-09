import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const readJson = (rel: string): unknown => JSON.parse(fs.readFileSync(path.join(repoRoot, rel), "utf8"));

interface PoolEntry {
  repo: string;
  sha: string;
  tsconfigTotal: number;
  rootLock: "pnpm" | "yarn" | "npm" | "none";
  arrayExtends: boolean;
  packageExtends: boolean;
  baseUrl: boolean;
  paths: boolean;
  allowJs: boolean;
  excludedBy: string[];
  hash: string;
  stratum: string;
  selected: "stratum-pick" | "fill" | null;
}
interface Corpus {
  schema: string;
  salt: string;
  excludeSources: string[];
  targetSize: number;
  pool: PoolEntry[];
}

const CORPUS_PATH = "docs/engineering/cib41-compat-corpus.json";
const SHA_OK = /^[0-9a-f]{40}$/;
const lc = (s: string): string => s.toLowerCase();

/** Repository names in the committed MVP1 corpus, partial-config frames and the v2 expansion queue (dev, dev_exposed and heldout alike). */
function excludedNames(): Set<string> {
  const names = new Set<string>();
  const v1 = readJson("corpus/split-TypeScript.json") as { repos: { full_name: string }[] };
  const v2 = readJson("corpus/split-TypeScript.v2.json") as {
    repos: { full_name: string }[];
    reclassified_out: { full_name: string }[];
  };
  const pv1 = readJson("corpus/partial/split-v1.json") as { assignments: Record<string, string> };
  const pv2 = readJson("corpus/v2/partial-split.v2.json") as { assignments: Record<string, string> };
  const queue = readJson("corpus/v2/expansion-queue-TypeScript.v2.json") as { queue: { full_name: string }[] };
  for (const r of [...v1.repos, ...v2.repos, ...v2.reclassified_out, ...queue.queue]) names.add(lc(r.full_name));
  for (const k of [...Object.keys(pv1.assignments), ...Object.keys(pv2.assignments)]) names.add(lc(k));
  return names;
}

function stratumOf(p: PoolEntry): string {
  if (p.arrayExtends) return "S1-array-extends";
  if (p.packageExtends) return "S2-package-extends";
  if (p.tsconfigTotal <= 3) return "S3-root-only";
  if (p.rootLock === "yarn") return "S4-yarn-root-lock";
  if (p.rootLock === "npm") return "S5-npm-root-lock";
  if (p.baseUrl) return "S6-pnpm-baseUrl";
  if (p.tsconfigTotal > 100) return "S7-pnpm-large";
  if (p.paths) return "S8-pnpm-paths";
  return "S9-pnpm-plain";
}

const byHash = (a: PoolEntry, b: PoolEntry): number => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0);

/** Re-derive the selection from the pool exactly as the written rule states. */
function selectRepos(c: Corpus, excluded: Set<string>): string[] {
  const elig = c.pool.filter((p) => !excluded.has(lc(p.repo)) && p.tsconfigTotal >= 1);
  const strata = [...new Set(elig.map(stratumOf))].sort();
  const picks = strata.map((s) => elig.filter((p) => stratumOf(p) === s).sort(byHash)[0]?.repo ?? "");
  const rest = elig.filter((p) => !picks.includes(p.repo)).sort(byHash);
  return [...picks, ...rest.slice(0, Math.max(0, c.targetSize - picks.length)).map((p) => p.repo)];
}

function problems(c: Corpus, excluded: Set<string>): string[] {
  const out: string[] = [];
  const sel = c.pool.filter((p) => p.selected !== null);
  if (sel.length < 10) out.push(`only ${sel.length} selected (need >= 10)`);
  const seen = new Set<string>();
  for (const p of c.pool) {
    if (seen.has(lc(p.repo))) out.push(`duplicate ${p.repo}`);
    seen.add(lc(p.repo));
    const expectedHash = createHash("sha256")
      .update(c.salt + lc(p.repo))
      .digest("hex");
    if (p.hash !== expectedHash) out.push(`hash mismatch ${p.repo}`);
    if (p.stratum !== stratumOf(p)) out.push(`stratum mismatch ${p.repo}`);
    if (!SHA_OK.test(p.sha) && p.sha !== "NOT_PINNED") out.push(`bad sha ${p.repo}`);
    if (excluded.has(lc(p.repo)) !== p.excludedBy.length > 0) out.push(`excludedBy out of sync ${p.repo}`);
  }
  for (const p of sel) {
    if (excluded.has(lc(p.repo))) out.push(`selected repo is in an excluded list: ${p.repo}`);
    if (p.excludedBy.length > 0) out.push(`selected repo has excludedBy: ${p.repo}`);
  }
  const derived = selectRepos(c, excluded).sort();
  const actual = sel.map((p) => p.repo).sort();
  if (JSON.stringify(derived) !== JSON.stringify(actual)) out.push("selection does not follow the written rule");
  return out;
}

const load = (): Corpus => structuredClone(readJson(CORPUS_PATH)) as Corpus;

describe("CIB-41 compat corpus (acceptance 1)", () => {
  const excluded = excludedNames();

  it("the committed corpus passes every guard", () => {
    expect(problems(load(), excluded)).toEqual([]);
  });

  it("excluded lists were actually read (not vacuously empty)", () => {
    expect(excluded.size).toBeGreaterThan(40);
    expect(excluded.has("cheeriojs/cheerio")).toBe(true);
  });

  it("covers every stratum the rule can produce from the eligible pool", () => {
    const c = load();
    const eligible = new Set(c.pool.filter((p) => !p.excludedBy.length && p.tsconfigTotal >= 1).map(stratumOf));
    const selected = new Set(c.pool.filter((p) => p.selected).map(stratumOf));
    expect([...eligible].filter((s) => !selected.has(s))).toEqual([]);
    expect(selected.size).toBeGreaterThanOrEqual(8);
  });

  it("rejects a selected repo that sits in an excluded list", () => {
    const c = load();
    const victim = c.pool.find((p) => p.selected);
    expect(victim).toBeDefined();
    const withVictim = new Set(excluded).add(lc(victim?.repo ?? ""));
    expect(problems(c, withVictim).length).toBeGreaterThan(0);
  });

  it("rejects a malformed sha but accepts the explicit NOT_PINNED marker", () => {
    const c = load();
    const first = c.pool[0] as PoolEntry;
    first.sha = "abc123";
    expect(problems(c, excluded)).toContain(`bad sha ${first.repo}`);
    first.sha = "NOT_PINNED";
    expect(problems(c, excluded).filter((x) => x.startsWith("bad sha"))).toEqual([]);
  });

  it("rejects a duplicate repository", () => {
    const c = load();
    c.pool.push({ ...(c.pool[0] as PoolEntry), repo: (c.pool[0] as PoolEntry).repo.toUpperCase() });
    expect(problems(c, excluded).some((x) => x.startsWith("duplicate"))).toBe(true);
  });

  it("rejects fewer than 10 selected repositories", () => {
    const c = load();
    for (const p of c.pool.filter((q) => q.selected).slice(0, 3)) p.selected = null;
    expect(problems(c, excluded).some((x) => x.startsWith("only"))).toBe(true);
  });

  it("rejects a hand-swapped selection that the rule would not make", () => {
    const c = load();
    const picked = c.pool.find((p) => p.selected === "fill") as PoolEntry;
    const other = c.pool.find((p) => !p.selected && !p.excludedBy.length && p.tsconfigTotal >= 1) as PoolEntry;
    picked.selected = null;
    other.selected = "fill";
    expect(problems(c, excluded)).toContain("selection does not follow the written rule");
  });
});
