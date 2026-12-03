import { describe, expect, it } from "vitest";
import { planPackageManager } from "../src/pm.ts";

describe("planPackageManager", () => {
  it("uses a frozen, script-less pnpm install when pnpm-lock.yaml is present (tag 1.1.415 layout)", () => {
    const p = planPackageManager(["pnpm-lock.yaml"], "pnpm@11.21.0");
    expect(p.manager).toBe("pnpm");
    expect(p.lockfile).toBe("pnpm-lock.yaml");
    expect(p.install).toEqual(["pnpm", "install", "--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile"]);
  });
  it("runs rspack with the codebax config for the overlay build", () => {
    expect(planPackageManager(["pnpm-lock.yaml"], "pnpm@11.21.0").buildOverlay).toEqual([
      "pnpm",
      "exec",
      "rspack",
      "build",
      "-c",
      "rspack.codebax.config.js",
    ]);
    expect(planPackageManager(["package-lock.json"], undefined).buildOverlay).toEqual([
      "npx",
      "--no-install",
      "rspack",
      "build",
      "-c",
      "rspack.codebax.config.js",
    ]);
  });
  it("uses npm ci --ignore-scripts for package-lock.json", () => {
    const p = planPackageManager(["package-lock.json"], undefined);
    expect(p.install).toEqual(["npm", "ci", "--ignore-scripts"]);
    expect(p.lockfile).toBe("package-lock.json");
  });
  it("refuses pnpm without an exact packageManager pin", () => {
    for (const pin of [undefined, "pnpm@11", "pnpm@^11.21.0", "yarn@4.0.0"]) {
      expect(() => planPackageManager(["pnpm-lock.yaml"], pin)).toThrow(/refusing/);
    }
  });
  it("refuses when no lockfile exists", () => {
    expect(() => planPackageManager([], "pnpm@11.21.0")).toThrow(/refusing/);
  });
});
