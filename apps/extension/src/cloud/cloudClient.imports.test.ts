// The cloud client has one shipped importer besides the sign-in core, the worker's wiring file (CIB-228), which takes its token store; no entrypoint does.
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
const importsCloudClient = (source: string): boolean =>
  importSpecifiers(source).some((s) => /(^|\/)cloudClient(\.[a-z]+)?$/.test(s));

describe("cloudClient is not imported by any entrypoint or shipped file", () => {
  const files = ["entrypoints", "src"]
    .flatMap(walk)
    // deviceSignIn is the sign-in core built on the client; it, the sw/cloudSignIn test (which builds a real core) and src/sw/swCloudRoute.ts (the
    // wiring file, reached only behind the build-time Cloud origin) are the allowed importers.
    .filter(
      (f) =>
        /\.(ts|tsx|js|mjs|mts)$/.test(f) &&
        !f.startsWith("src/cloud/cloudClient") &&
        !f.startsWith("src/cloud/deviceSignIn") &&
        f !== "src/sw/cloudSignIn.test.ts" &&
        f !== "src/sw/cloudSignIn.session.test.ts" &&
        // swCloudDefinition.test.ts seeds and clears the session token through the real token store.
        f !== "src/sw/swCloudDefinition.test.ts" &&
        f !== "src/sw/swCloudRoute.ts",
    );

  it("scans a non-empty tree", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("finds no importer", () => {
    expect(files.filter((f) => importsCloudClient(fs.readFileSync(path.join(pkg, f), "utf8")))).toEqual([]);
  });

  it("FAILING CONTROL: the scan flags static, dynamic and re-export forms", () => {
    for (const src of [
      'import { createCloudClient } from "./cloud/cloudClient";',
      'const m = await import("../cloud/cloudClient.js");',
      'export * from "./cloudClient";',
    ])
      expect(importsCloudClient(src), src).toBe(true);
    expect(importsCloudClient('import { x } from "./cloud";')).toBe(false);
  });
});
