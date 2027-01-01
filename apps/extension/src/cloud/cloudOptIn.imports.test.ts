// The cloud opt-in module has exactly one shipped importer, the options entry (CIB-228, ADR-0011 options gate). It is mounted only when the build has a
// Cloud API origin; no other entrypoint or shipped file may import it.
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
const importsCloudOptIn = (source: string): boolean =>
  importSpecifiers(source).some((s) => /(^|\/)cloudOptIn(\.[a-z]+)?$/.test(s));

describe("cloudOptIn is not imported by any entrypoint or shipped file", () => {
  const files = ["entrypoints", "src"]
    .flatMap(walk)
    .filter((f) => /\.(ts|tsx|js|mjs|mts)$/.test(f) && !f.startsWith("src/cloud/cloudOptIn"));

  it("scans a non-empty tree", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("is imported only by the options entry", () => {
    expect(files.filter((f) => importsCloudOptIn(fs.readFileSync(path.join(pkg, f), "utf8")))).toEqual([
      "entrypoints/options/main.ts",
    ]);
  });

  it("FAILING CONTROL: the scan flags static, dynamic and re-export forms", () => {
    for (const src of [
      'import { createCloudOptIn } from "./cloud/cloudOptIn";',
      'const m = await import("../cloud/cloudOptIn.js");',
      'export * from "./cloudOptIn";',
    ])
      expect(importsCloudOptIn(src), src).toBe(true);
    expect(importsCloudOptIn('import { x } from "./cloud";')).toBe(false);
  });
});
