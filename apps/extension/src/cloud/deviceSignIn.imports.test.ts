// The sign-in modules have exactly three shipped importers (CIB-228 wiring); the default OSS bundle still contains none of them, because the two
// that reach the network are behind the build-time Cloud origin: the worker's wiring file (src/sw/swCloudRoute.ts, which imports the core and the
// handler) and the options panel (src/options/cloudPanel.ts, which imports only the pure wire shapes). No entrypoint imports them directly.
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
const importsSignIn = (source: string): boolean =>
  importSpecifiers(source).some((s) => /(^|\/)(deviceSignIn|cloudSignIn|cloudWire)(\.[a-z]+)?$/.test(s));

describe("deviceSignIn, cloudSignIn and cloudWire have only the two named importers", () => {
  const files = ["entrypoints", "src"]
    .flatMap(walk)
    .filter(
      (f) =>
        /\.(ts|tsx|js|mjs|mts)$/.test(f) &&
        !f.startsWith("src/cloud/deviceSignIn") &&
        !f.startsWith("src/sw/cloudSignIn") &&
        !f.startsWith("src/options/cloudWire"),
    );

  it("scans a non-empty tree", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("is imported only by the worker wiring file and the options panel", () => {
    expect(files.filter((f) => importsSignIn(fs.readFileSync(path.join(pkg, f), "utf8")))).toEqual([
      "src/options/cloudPanel.ts",
      "src/sw/swCloudRoute.ts",
    ]);
  });

  it("FAILING CONTROL: the scan flags static, dynamic and re-export forms", () => {
    for (const src of [
      'import { createDeviceSignIn } from "./cloud/deviceSignIn";',
      'const m = await import("../sw/cloudSignIn.js");',
      'export * from "./cloudWire";',
    ])
      expect(importsSignIn(src), src).toBe(true);
    expect(importsSignIn('import { x } from "./cloudClient";')).toBe(false);
  });
});
