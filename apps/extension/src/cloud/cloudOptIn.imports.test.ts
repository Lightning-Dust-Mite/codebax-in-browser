// The cloud opt-in module has exactly two shipped importers (CIB-228): the options entry (ADR-0011 options gate), and the worker's wiring file, which
// reads only its flag store so the worker can tell whether Cloud is on. Both are reached only when the build has a Cloud API origin.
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
    // src/sw/swCloudRoute.test.ts, swCloudDefinition.test.ts and cloudDefinition.e2e.test.ts set the flag in their fake IndexedDB through the real store.
    .filter(
      (f) =>
        /\.(ts|tsx|js|mjs|mts)$/.test(f) &&
        !f.startsWith("src/cloud/cloudOptIn") &&
        f !== "src/sw/swCloudRoute.test.ts" &&
        f !== "src/sw/swCloudDefinition.test.ts" &&
        f !== "src/sw/cloudDefinition.e2e.test.ts",
    );

  it("scans a non-empty tree", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("is imported only by the options entry and the worker wiring file", () => {
    expect(files.filter((f) => importsCloudOptIn(fs.readFileSync(path.join(pkg, f), "utf8")))).toEqual([
      "entrypoints/options/main.ts",
      "src/sw/swCloudRoute.ts",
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
