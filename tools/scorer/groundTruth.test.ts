import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type HoverLabel,
  loadGroundTruth,
  type Provenance,
  type ReferencesLabel,
  resolveLocator,
  scoreHover,
  scoreReferences,
  summarize,
  validateLabels,
} from "./groundTruth.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/ground-truth");
const gt = loadGroundTruth(root);

const SRC = { "a.ts": "export const x = 1;\nx; x;\nconst s = '😀'; x;\n" };
const ref: ReferencesLabel = {
  id: "R",
  kind: "references",
  project: "p",
  declaration: { file: "a.ts", line: 1, token: "x", nth: 0 },
  required: [{ file: "a.ts", line: 2, token: "x", nth: 0 }],
  neutral: [{ file: "a.ts", line: 2, token: "x", nth: 1 }],
};
const pos = (line: number, col: number) => ({ file: "a.ts", line, col });

describe("resolveLocator", () => {
  it("returns the UTF-16 column of the nth whole identifier and rejects partial matches", () => {
    expect(resolveLocator("let ab = a + ab;", { file: "f", line: 1, token: "ab", nth: 1 })).toEqual({
      file: "f",
      line: 1,
      col: 13,
    });
    expect(resolveLocator("let ab = a;", { file: "f", line: 1, token: "a", nth: 0 }).col).toBe(9);
    // an astral character before the token counts as two UTF-16 units
    expect(resolveLocator(SRC["a.ts"], { file: "a.ts", line: 3, token: "x", nth: 0 }).col).toBe(16);
  });
  it("throws on a locator that does not resolve", () => {
    expect(() => resolveLocator("a", { file: "f", line: 1, token: "a", nth: 1 })).toThrow();
    expect(() => resolveLocator("a", { file: "f", line: 2, token: "a", nth: 0 })).toThrow();
  });
});

describe("scoreReferences", () => {
  it("passes an exact answer and tolerates a neutral position", () => {
    expect(scoreReferences(ref, [pos(2, 0)], SRC).verdict).toBe("PASS");
    expect(scoreReferences(ref, [pos(2, 0), pos(2, 3)], SRC).verdict).toBe("PASS");
  });
  it("fails and names a missing required usage; an abstention misses everything", () => {
    const r = scoreReferences(ref, [], SRC);
    expect(r.verdict).toBe("FAIL");
    expect(r.missing).toEqual(["a.ts:2:0"]);
    expect(scoreReferences(ref, null, SRC).missing).toEqual(["a.ts:2:0"]);
  });
  it("fails when the declaration site or any other position is returned", () => {
    const r = scoreReferences(ref, [pos(2, 0), pos(1, 13)], SRC);
    expect(r.verdict).toBe("FAIL");
    expect(r.unexpected).toEqual(["a.ts:1:13"]);
    expect(scoreReferences(ref, [pos(2, 0), pos(3, 16)], SRC).unexpected).toEqual(["a.ts:3:16"]);
  });
});

describe("scoreHover", () => {
  const mk = (expect: HoverLabel["expect"]): HoverLabel => ({
    id: "H",
    kind: "hover",
    project: "p",
    at: { file: "a.ts", line: 1, token: "x", nth: 0 },
    expect,
  });
  it("matches any accepted string after whitespace normalisation, exactly otherwise", () => {
    const l = mk({ any_of: ["const x: number", "const y"] });
    expect(scoreHover(l, "const   x:\n number").verdict).toBe("PASS");
    expect(scoreHover(l, "const x: number;").verdict).toBe("FAIL");
    expect(scoreHover(l, null).verdict).toBe("FAIL");
  });
  it("scores abstention labels and ignores neutral ones", () => {
    expect(scoreHover(mk({ abstain: true }), null).verdict).toBe("PASS");
    expect(scoreHover(mk({ abstain: true }), "const x").verdict).toBe("FAIL");
    expect(scoreHover(mk({ neutral: true }), "anything").verdict).toBe("NEUTRAL");
    expect(scoreHover(mk({ neutral: true }), null).verdict).toBe("NEUTRAL");
  });
});

describe("summarize", () => {
  it("counts PASS, FAIL and NEUTRAL per kind and never folds NEUTRAL into PASS", () => {
    const s = summarize([
      { id: "a", kind: "hover", verdict: "PASS" },
      { id: "b", kind: "hover", verdict: "NEUTRAL" },
      { id: "c", kind: "references", verdict: "FAIL" },
    ]);
    expect(s).toMatchObject({ total: 3, pass: 1, fail: 1, neutral: 1 });
    expect(s.byKind.hover).toEqual({ pass: 1, fail: 0, neutral: 1 });
  });
});

describe("the committed ground truth", () => {
  it("is well formed: every label resolves in its fixture and has independent provenance", () => {
    expect(validateLabels(gt.labels, gt.provenance, gt.sourcesOf)).toEqual([]);
    expect(gt.labels.filter((l) => l.kind === "references").length).toBeGreaterThanOrEqual(10);
    expect(gt.labels.filter((l) => l.kind === "hover").length).toBeGreaterThanOrEqual(10);
  });

  it("a hand-built perfect answer built from the labels alone scores all PASS (scorer self-consistency, not an analyzer result)", () => {
    for (const l of gt.labels) {
      if (l.kind !== "references") continue;
      const src = gt.sourcesOf(l.project);
      const answer = l.required.map((r) => resolveLocator(src[r.file] as string, r));
      expect(scoreReferences(l, answer, src).verdict).toBe("PASS");
      expect(
        scoreReferences(l, [...answer, resolveLocator(src[l.declaration.file] as string, l.declaration)], src).verdict,
      ).toBe("FAIL");
    }
  });

  const baseProv = (): Provenance => structuredClone(gt.provenance);
  it("rejects a label with no provenance, an analyzer-derived basis, or a mis-stated independence flag", () => {
    const p = baseProv();
    delete p.entries[gt.labels[0]?.id as string];
    expect(validateLabels(gt.labels, p, gt.sourcesOf).some((m) => m.includes("no provenance entry"))).toBe(true);

    const q = baseProv();
    (q.entries[gt.labels[1]?.id as string] as { basis: string }).basis =
      "taken from what the language service returned";
    expect(validateLabels(gt.labels, q, gt.sourcesOf).some((m) => m.includes("names an analyzer"))).toBe(true);

    const r = baseProv();
    r.independence.derived_from_analyzer = true;
    expect(validateLabels(gt.labels, r, gt.sourcesOf).some((m) => m.includes("derived_from_analyzer"))).toBe(true);
  });

  it("rejects a label that lists the declaration as a usage", () => {
    const bad: ReferencesLabel = {
      id: "REF-MOD-add",
      kind: "references",
      project: "modules",
      declaration: { file: "lib.ts", line: 1, token: "add", nth: 0 },
      required: [{ file: "lib.ts", line: 1, token: "add", nth: 0 }],
      neutral: [],
    };
    const labels = gt.labels.map((l) => (l.id === bad.id ? bad : l));
    expect(validateLabels(labels, gt.provenance, gt.sourcesOf).some((m) => m.includes("declaration site"))).toBe(true);
  });
});
