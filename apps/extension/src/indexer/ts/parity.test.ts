// Parity of the indexer against the hand-labelled TypeScript fixtures (tests/fixtures/semantic/ts, labels.json), scored with the
// definition rules of tools/scorer/score.py: a usage is correct if its answer is the label's definition or one of its
// `def_alternatives`; `alias_refs` count and must resolve THROUGH the alias; abstention lowers coverage, never precision; the
// declaration occurrence is excluded. Labels locate a token by line, text and nth occurrence; positions here are UTF-16 (the
// scorer's code-point columns and the shard's UTF-16 columns are both derived from the same token, so there is nothing to convert).
// Reference (find-usages) metrics are not scored: this phase writes definition shards only.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { locate, shardOf } from "../../../tests/support/shardQuery";
import { loadLibFiles } from "../../../tests/support/tsLibs";
import { lookup } from "../../defShard";
import { indexSnapshot } from "./indexSnapshot";

type Loc = { file: string; line: number; token: string; nth: number };
type Label = {
  id: string;
  lang: string;
  def: Loc;
  refs: Loc[];
  alias_refs?: Loc[];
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
    expect(coverage.occurrences.abstainedByReason["unresolved-module"] ?? 0).toBe(0);
  });
});
