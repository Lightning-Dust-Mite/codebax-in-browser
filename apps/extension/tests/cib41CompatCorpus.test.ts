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
  rankingExposure: { file: string; rank: number } | null;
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

const RANKING = "corpus/candidates/ranking-TypeScript.json";
/** Frame files: a pick may appear only under `excluded`. Frame input: only under `records`. */
const FRAME_FILES = [
  "corpus/partial/frame-v1.json",
  "corpus/v2/partial-frame.v2.json",
  "corpus/v2/freeze2/partial-frame.freeze2.json",
  "corpus/v2/continuation/partial-frame.continuation.json",
];
const FRAME_INPUT = "corpus/partial/frame-input-v1.json";

function jsonFilesIn(rel: string): string[] {
  return fs
    .readdirSync(path.join(repoRoot, rel))
    .filter((f) => f.endsWith(".json"))
    .map((f) => `${rel}/${f}`);
}

/** Top-level key under which `name` occurs anywhere (as a string value or an object key); null if absent. */
function topKeysMentioning(doc: unknown, name: string): string[] {
  const hits: string[] = [];
  const mentions = (o: unknown): boolean => {
    if (typeof o === "string") return lc(o) === name;
    if (Array.isArray(o)) return o.some(mentions);
    if (o && typeof o === "object") return Object.entries(o).some(([k, v]) => lc(k) === name || mentions(v));
    return false;
  };
  for (const [k, v] of Object.entries(doc as Record<string, unknown>)) if (mentions(v)) hits.push(k);
  return hits;
}

function rankOf(name: string): number | null {
  const r = readJson(RANKING) as { ranking: { full_name: string }[] };
  const i = r.ranking.findIndex((x) => lc(x.full_name) === lc(name));
  return i < 0 ? null : i + 1;
}

/**
 * Gate B integrity: a pick must not be a heldout, draw, split, queue or frame member anywhere, in any corpus version
 * (v1, v2, freeze2, continuation). It may appear in a frame file only as `excluded`, in the frame input as a record,
 * and in the ranking, where the JSON must declare it in `rankingExposure` with the right rank.
 */
function exposureProblems(c: Corpus, files: string[]): string[] {
  const out: string[] = [];
  for (const p of c.pool.filter((q) => q.selected !== null)) {
    const name = lc(p.repo);
    for (const f of files) {
      const hits = topKeysMentioning(readJson(f), name);
      if (hits.length === 0) continue;
      if (f === RANKING) {
        const r = rankOf(p.repo);
        if (p.rankingExposure?.rank !== r || p.rankingExposure?.file !== RANKING)
          out.push(`rankingExposure missing or wrong for ${p.repo} (rank ${r})`);
      } else if (FRAME_FILES.includes(f)) {
        if (hits.some((h) => h !== "excluded")) out.push(`${p.repo} is a member of ${f} (${hits.join(",")})`);
      } else if (f === FRAME_INPUT) {
        if (hits.some((h) => h !== "records")) out.push(`${p.repo} unexpected in ${f}`);
      } else out.push(`${p.repo} appears in ${f} (${hits.join(",")})`);
    }
    if (p.rankingExposure !== null && rankOf(p.repo) === null) out.push(`rankingExposure claims absent repo ${p.repo}`);
  }
  return out;
}

const EXPOSURE_FILES = [
  RANKING,
  ...FRAME_FILES,
  FRAME_INPUT,
  ...jsonFilesIn("corpus/v2/freeze2"),
  ...jsonFilesIn("corpus/v2/continuation"),
];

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

  it("no pick is a heldout, draw, split or frame member in any corpus version; ranking picks are declared", () => {
    expect(exposureProblems(load(), EXPOSURE_FILES)).toEqual([]);
    const declared = load()
      .pool.filter((p) => p.selected && p.rankingExposure)
      .map((p) => p.repo)
      .sort();
    expect(declared).toEqual(
      ["TanStack/query", "TanStack/router", "puppeteer/puppeteer", "umijs/umi", "withastro/astro"].sort(),
    );
  });

  it("exposure check covers freeze2 and continuation files (not vacuous)", () => {
    expect(EXPOSURE_FILES.filter((f) => f.includes("freeze2/")).length).toBeGreaterThan(3);
    expect(EXPOSURE_FILES.filter((f) => f.includes("continuation/")).length).toBeGreaterThan(3);
  });

  it("rejects a pick that is a heldout member of a split or draw file", () => {
    const c = load();
    const cheerio = { ...(c.pool[0] as PoolEntry), repo: "cheeriojs/cheerio", selected: "fill" as const };
    expect(
      exposureProblems({ ...c, pool: [cheerio] }, EXPOSURE_FILES.concat(["corpus/partial/split-v1.json"])).length,
    ).toBeGreaterThan(0);
  });

  it("rejects a pick that is a member (not excluded) of a frame, via the same detector", () => {
    const doc = { members: [{ repo: "umijs/umi" }], excluded: [] };
    expect(topKeysMentioning(doc, "umijs/umi")).toEqual(["members"]);
  });

  it("rejects a ranking pick whose rankingExposure is removed or wrong", () => {
    const c = load();
    const hit = c.pool.find((p) => p.selected && p.rankingExposure) as PoolEntry;
    const saved = hit.rankingExposure;
    hit.rankingExposure = null;
    expect(exposureProblems(c, [RANKING]).length).toBeGreaterThan(0);
    hit.rankingExposure = { file: RANKING, rank: (saved?.rank ?? 0) + 1 };
    expect(exposureProblems(c, [RANKING]).length).toBeGreaterThan(0);
  });
});
