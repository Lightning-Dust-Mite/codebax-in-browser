// Runs the extension's TypeScript analyzer over the hand-authored ground-truth fixtures (CIB-12) and scores it against the frozen
// labels with tools/scorer/groundTruth.ts. The labels were committed before this adapter existed and are never read from the analyzer.
// The test asserts that every label was scored; it does NOT assert that the analyzer passes: per-case PASS and FAIL are the result
// (set GT_REPORT=<file> to write them as JSON) and are recorded in docs/engineering/evidence/CIB-12/.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type CaseResult,
  type Label,
  loadGroundTruth,
  type Position,
  resolveLocator,
  scoreHover,
  scoreReferences,
  summarize,
  validateLabels,
} from "../../../../../tools/scorer/groundTruth.ts";
import { locate, shardOf } from "../../../tests/support/shardQuery";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { decodeHoverShard, hoverAt } from "../../hoverShard";
import { decodeRefShard } from "../../refShard";
import { analyze } from "./analyzerHost";
import { indexSnapshot } from "./indexSnapshot";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../tests/fixtures/ground-truth");
const gt = loadGroundTruth(root);
const libFiles = loadLibFiles();

function refsAnswer(project: string, label: Extract<Label, { kind: "references" }>): Position[] | null {
  const sources = gt.sourcesOf(project);
  const v = analyze({
    language: "typescript",
    files: snapshotOf(sources),
    inputComplete: true,
    libFiles,
    inferredLib: ["lib.es5.d.ts"],
  });
  if (v.status !== "complete" || v.refs === undefined) return null;
  const decl = resolveLocator(sources[label.declaration.file] as string, label.declaration);
  const bytes = v.refs.get(label.declaration.file);
  if (bytes === undefined) return [];
  const d = decodeRefShard(bytes, label.declaration.file);
  if (!d.ok) throw new Error(d.reason);
  const { paths, syms, rows } = d.shard;
  const out: Position[] = [];
  let r = 0;
  for (let i = 0; i < d.shard.symFlags.length; i++) {
    const n = syms[3 * i + 2] as number;
    if (syms[3 * i] === decl.line && syms[3 * i + 1] === decl.col)
      for (let k = 0; k < n; k++)
        out.push({
          file: paths[rows[4 * (r + k)] as number] as string,
          line: rows[4 * (r + k) + 1] as number,
          col: rows[4 * (r + k) + 2] as number,
        });
    r += n;
  }
  return out;
}

function hoverAnswer(project: string, label: Extract<Label, { kind: "hover" }>): string | null {
  const sources = gt.sourcesOf(project);
  const out = indexSnapshot(snapshotOf(sources), { libFiles, inferredLib: ["lib.es5.d.ts"], hover: true });
  if (out.status !== "complete") throw new Error(out.status);
  const bytes = out.hoverShards?.get(label.at.file);
  if (bytes === undefined) return null;
  const d = decodeHoverShard(bytes, label.at.file);
  if (!d.ok) throw new Error(d.reason);
  const text = sources[label.at.file] as string;
  return hoverAt(
    d.shard,
    shardOf(out.shards, label.at.file),
    label.at.line,
    locate(text, label.at.line, label.at.token, label.at.nth),
  );
}

describe("extension TypeScript analyzer scored against the frozen ground truth", () => {
  it("scores every label and reports per-case results", () => {
    expect(validateLabels(gt.labels, gt.provenance, gt.sourcesOf)).toEqual([]);
    const results: CaseResult[] = gt.labels.map((l) =>
      l.kind === "references"
        ? scoreReferences(l, refsAnswer(l.project, l), gt.sourcesOf(l.project))
        : scoreHover(l, hoverAnswer(l.project, l)),
    );
    expect(results.length).toBe(gt.labels.length);
    const report = process.env["GT_REPORT"];
    if (report !== undefined)
      fs.writeFileSync(report, `${JSON.stringify({ summary: summarize(results), results }, null, 2)}\n`);
  });
});
