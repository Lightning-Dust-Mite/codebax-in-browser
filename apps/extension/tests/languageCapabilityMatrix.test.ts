import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const jsonPath = path.join(repoRoot, "docs", "engineering", "language-capability-matrix.json");
const mdPath = path.join(repoRoot, "docs", "engineering", "LANGUAGE-CAPABILITY-MATRIX.md");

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
