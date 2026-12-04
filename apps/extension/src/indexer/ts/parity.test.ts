// Parity of the indexer against the hand-labelled TypeScript fixtures (tests/fixtures/semantic/ts, labels.json), scored with the
// definition rules of tools/scorer/score.py: a usage is correct if its answer is the label's definition or one of its
// `def_alternatives`; `alias_refs` count and must resolve THROUGH the alias; abstention lowers coverage, never precision; the
// declaration occurrence is excluded. Labels locate a token by line, text and nth occurrence; positions here are UTF-16 (the
// scorer's code-point columns and the shard's UTF-16 columns are both derived from the same token, so there is nothing to convert).
// Reference (find-usages) metrics are scored on the CBXR shards derived from these definition shards (usages.ts) with the scorer's
// reference rules: the predicted set of a symbol is its CBXR rows, minus every accepted definition, optional_refs and alias_refs.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { groupFromDefs, groupFromRefs } from "../../../tests/support/refQuery";
import { locate, shardOf } from "../../../tests/support/shardQuery";
import { loadLibFiles } from "../../../tests/support/tsLibs";
import { lookup } from "../../defShard";
import { decodeRefShard, usagesOf } from "../../refShard";
import { buildRefShards, DEFAULT_REF_CAPS } from "../usages";
import { indexSnapshot } from "./indexSnapshot";

type Loc = { file: string; line: number; token: string; nth: number };
type Label = {
  id: string;
  lang: string;
  def: Loc;
  refs: Loc[];
  alias_refs?: Loc[];
  optional_refs?: Loc[];
  def_alternatives?: Loc[];
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..", "tests/fixtures/semantic");
const labels = (
  JSON.parse(fs.readFileSync(path.join(root, "labels.json"), "utf8")) as { symbols: Label[] }
).symbols.filter((s) => s.lang === "ts");

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}
const sources: Record<string, string> = {};
for (const f of walk(path.join(root, "ts")))
  sources[path.relative(root, f).split(path.sep).join("/")] = fs.readFileSync(f, "utf8");
const enc = new TextEncoder();
const snapshot = new Map(Object.entries(sources).map(([k, v]) => [k, enc.encode(v)]));

const out = indexSnapshot(snapshot, { libFiles: loadLibFiles() });
if (out.status !== "complete") throw new Error("cancelled");
const { shards, coverage } = out;

const at = (l: Loc): string => `${l.file}:${l.line}:${locate(sources[l.file] as string, l.line, l.token, l.nth)}`;

type Verdict = "correct" | "wrong" | "unresolved";
function judge(label: Label, occurrence: Loc): { verdict: Verdict; got: string } {
  const ok = new Set([at(label.def), ...(label.def_alternatives ?? []).map(at)]);
  const col = locate(sources[occurrence.file] as string, occurrence.line, occurrence.token, occurrence.nth);
  const hit = lookup(shardOf(shards, occurrence.file), occurrence.line, col);
  if (hit === null) return { verdict: "unresolved", got: "no occurrence covers the token" };
  if (hit.kind !== "definition") return { verdict: "unresolved", got: hit.kind };
  const got = `${hit.path}:${hit.line}:${hit.start}`;
  return { verdict: ok.has(got) ? "correct" : "wrong", got };
}

describe("parity with tests/fixtures/semantic/ts labels", () => {
  const scored = labels.flatMap((l) =>
    [...l.refs, ...(l.alias_refs ?? [])].map((o) => ({ id: l.id, o, ...judge(l, o) })),
  );
  it("finds the labelled ts symbols", () => {
    expect(labels.length).toBe(16);
    expect(scored.length).toBe(30);
  });
  it("answers every labelled usage and alias token with an accepted definition (no wrong, no abstention)", () => {
    expect(
      scored.filter((s) => s.verdict !== "correct").map((s) => `${s.id} ${s.o.file}:${s.o.line} ${s.got}`),
    ).toEqual([]);
  });
  it("resolves the four alias tokens of ts.reexport.util through the chain to a.ts", () => {
    const alias = scored.filter((s) => s.id === "ts.reexport.util" && s.o.token === "renamed");
    expect(alias).toHaveLength(4);
    expect(alias.every((s) => s.verdict === "correct" && s.got === "ts/reexport/a.ts:1:16")).toBe(true);
  });
  it("skips no fixture file and abstains on no import in the fixtures", () => {
    expect(coverage.files.skipped).toBe(0);
    expect(coverage.occurrences.abstainedByReason["unresolved-alias"] ?? 0).toBe(0);
  });
});

describe("reference parity of the CBXR shards derived from the definition shards", () => {
  const defs = new Map([...shards.keys()].map((k) => [k, shardOf(shards, k)]));
  const refs = buildRefShards(defs, DEFAULT_REF_CAPS);

  /** `file:line:col` of every row of the symbol declared at `where`, or null when the symbol is not in any CBXR. */
  function predicted(where: Loc): Set<string> | null {
    const bytes = refs.shards.get(where.file);
    if (bytes === undefined) return null;
    const d = decodeRefShard(bytes, where.file);
    if (!d.ok) throw new Error(`bad CBXR ${where.file}: ${d.reason}`);
    const line = where.line;
    const col = locate(sources[where.file] as string, line, where.token, where.nth);
    const u = usagesOf(d.shard, line, col);
    if (u === null) return null;
    const out = new Set<string>();
    for (let k = 0; k < u.rows.length; k += 4)
      out.add(`${d.shard.paths[u.rows[k] as number]}:${u.rows[k + 1]}:${u.rows[k + 2]}`);
    return out;
  }

  const score = (): { tp: number; fp: number; fn: number; missing: string[] } => {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    const missing: string[] = [];
    for (const l of labels) {
      const okDefs = new Set([at(l.def), ...(l.def_alternatives ?? []).map(at)]);
      const neutral = new Set([...(l.optional_refs ?? []).map(at), ...(l.alias_refs ?? []).map(at)]);
      const want = new Set(l.refs.map(at));
      const got = new Set<string>();
      let found = false;
      for (const where of [l.def, ...(l.def_alternatives ?? [])]) {
        const p = predicted(where);
        if (p === null) continue;
        found = true;
        for (const r of p) got.add(r);
      }
      if (!found) missing.push(l.id);
      for (const r of okDefs) got.delete(r);
      for (const r of neutral) got.delete(r);
      for (const r of want)
        if (got.has(r)) tp++;
        else fn++;
      for (const r of got) if (!want.has(r)) fp++;
    }
    return { tp, fp, fn, missing };
  };

  it("meets the product target on the TypeScript labels: reference precision >= 99% and recall >= 95%", () => {
    const { tp, fp, fn, missing } = score();
    const precision = tp / (tp + fp);
    const recall = tp / (tp + fn);
    console.log(
      `CBX_REF_PARITY tp=${tp} fp=${fp} fn=${fn} precision=${precision} recall=${recall} missing=${missing.length}`,
    );
    expect(missing).toEqual([]);
    expect(precision).toBeGreaterThanOrEqual(0.99);
    expect(recall).toBeGreaterThanOrEqual(0.95);
  });

  it("builds every shard without hitting a cap", () => {
    expect(refs.partialSymbols).toBe(0);
  });

  it("derives the current-file group from CBXS equal to the CBXR rows of that file, for every fixture file", () => {
    expect(defs.size).toBeGreaterThan(0);
    for (const [file, shard] of defs) expect(groupFromRefs(refs.shards, file)).toEqual(groupFromDefs(shard));
  });
});
