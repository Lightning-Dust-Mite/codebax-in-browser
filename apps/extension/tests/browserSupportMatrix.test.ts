import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const jsonPath = path.join(repoRoot, "docs", "engineering", "browser-support-matrix.json");
const mdPath = path.join(repoRoot, "docs", "engineering", "BROWSER-SUPPORT-MATRIX.md");

interface Row {
  id: string;
  browser: string;
  tier: string;
  plannedSlot: string;
  claim: string;
  status: string;
  evidenceLevel: string;
  supportClaim?: string;
  artifact: string[];
  source: string[];
  note: string;
}
interface Matrix {
  schema: number;
  statuses: string[];
  evidenceLevels: string[];
  rows: Row[];
}
const matrix = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as Matrix;
const exists = (a: string): boolean => fs.existsSync(path.join(repoRoot, a));

describe("browser support matrix (CIB-105)", () => {
  it("is versioned and restricts statuses to the allowed vocabulary", () => {
    expect(matrix.schema).toBe(1);
    expect([...matrix.statuses].sort()).toEqual(["DEFERRED", "NOT_RUN", "NOT_VERIFIED", "PASS"]);
    expect(matrix.rows.length).toBeGreaterThan(0);
    for (const r of matrix.rows) {
      for (const k of ["id", "browser", "tier", "plannedSlot", "claim", "note"] as const) {
        expect(r[k].length, `${r.id}.${k}`).toBeGreaterThan(0);
      }
      expect(matrix.statuses, r.id).toContain(r.status);
      expect(matrix.evidenceLevels, r.id).toContain(r.evidenceLevel);
    }
  });
  it("has unique row ids", () => {
    const ids = matrix.rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("lets a row be PASS only with real-run evidence and existing artifacts under docs/engineering/evidence/", () => {
    for (const r of matrix.rows) {
      if (r.status !== "PASS") continue;
      expect(["REAL_DEVICE", "DESKTOP_REAL"], `${r.id} evidenceLevel`).toContain(r.evidenceLevel);
      expect(r.artifact.length, `${r.id} has no artifact`).toBeGreaterThan(0);
      for (const a of r.artifact) {
        expect(a.startsWith("docs/engineering/evidence/"), `${r.id}: ${a} not under evidence/`).toBe(true);
        expect(exists(a), `${r.id}: ${a}`).toBe(true);
      }
    }
  });
  it("makes no SUPPORTED claim without a REAL_DEVICE or DESKTOP_REAL artifact that exists", () => {
    for (const r of matrix.rows) {
      if (r.supportClaim !== "SUPPORTED") continue;
      expect(["REAL_DEVICE", "DESKTOP_REAL"], r.id).toContain(r.evidenceLevel);
      expect(r.artifact.length, r.id).toBeGreaterThan(0);
      for (const a of r.artifact) expect(exists(a), `${r.id}: ${a}`).toBe(true);
    }
  });
  it("cites existing sources for every row", () => {
    for (const r of matrix.rows) {
      expect(r.source.length, r.id).toBeGreaterThan(0);
      for (const s of r.source) expect(exists(s), `${r.id}: ${s}`).toBe(true);
    }
  });
  it("is mirrored by the reading copy: every row id appears in the markdown", () => {
    const md = fs.readFileSync(mdPath, "utf8");
    for (const r of matrix.rows) expect(md, r.id).toContain(`\`${r.id}\``);
  });
});
