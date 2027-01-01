// The proof-key module stays out of the default OSS bundle until the CIB-228 integration: no entrypoint or other shipped file may import it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { importSpecifiers } from "../gates/boundaries";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const walk = (dir: string): string[] => {
  const abs = path.join(pkg, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    return e.isDirectory() ? (e.name === "node_modules" ? [] : walk(rel)) : [rel];
  });
};
const importsProofKey = (source: string): boolean =>
  importSpecifiers(source).some((s) => /(^|\/)proofKey(\.[a-z]+)?$/.test(s));

describe("proofKey is not imported by any entrypoint or shipped file", () => {
  const files = ["entrypoints", "src"]
    .flatMap(walk)
    .filter(
      (f) =>
        /\.(ts|tsx|js|mjs|mts)$/.test(f) &&
        !f.startsWith("src/cloud/proofKey") &&
        !f.startsWith("src/cloud/cloudClient") &&
        !f.startsWith("src/cloud/deviceSignIn") &&
        f !== "src/sw/cloudSignIn.test.ts" &&
        f !== "src/sw/cloudSignIn.session.test.ts",
    );

  it("scans a non-empty tree", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("finds no importer", () => {
    expect(files.filter((f) => importsProofKey(fs.readFileSync(path.join(pkg, f), "utf8")))).toEqual([]);
  });

  it("FAILING CONTROL: the scan flags static, dynamic and re-export forms", () => {
    for (const src of [
      'import { signProof } from "./cloud/proofKey";',
      'const m = await import("../cloud/proofKey.js");',
      'export * from "./proofKey";',
    ])
      expect(importsProofKey(src), src).toBe(true);
    expect(importsProofKey('import { x } from "./proof";')).toBe(false);
  });
});
