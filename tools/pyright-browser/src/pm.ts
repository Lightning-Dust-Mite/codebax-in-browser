// Chooses the install/audit/build commands from the lockfile the pinned checkout actually ships.
// Tag 1.1.415 ships `pnpm-lock.yaml` and a root `packageManager` field, not `package-lock.json` (found by the first real run, CIB-22).

export interface PmPlan {
  manager: "npm" | "pnpm";
  lockfile: "package-lock.json" | "pnpm-lock.yaml";
  install: string[];
  audit: string[];
  build: string[];
  /** Runs the codebax rspack config (copied from the overlay) instead of upstream's `build:browser`. */
  buildOverlay: string[];
}

/** Pure: `lockfiles` are the lockfile names present at the checkout root, `packageManager` the root package.json field. */
export function planPackageManager(lockfiles: readonly string[], packageManager: string | undefined): PmPlan {
  if (lockfiles.includes("pnpm-lock.yaml")) {
    if (!packageManager || !/^pnpm@\d+\.\d+\.\d+$/.test(packageManager)) {
      throw new Error(
        `refusing: pnpm-lock.yaml without an exact pnpm@x.y.z packageManager pin (got ${packageManager})`,
      );
    }
    return {
      manager: "pnpm",
      lockfile: "pnpm-lock.yaml",
      install: ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile"],
      audit: ["pnpm", "audit", "--json"],
      build: ["pnpm", "run", "build:browser"],
      buildOverlay: ["pnpm", "exec", "rspack", "build", "-c", "rspack.codebax.config.js"],
    };
  }
  if (lockfiles.includes("package-lock.json")) {
    return {
      manager: "npm",
      lockfile: "package-lock.json",
      install: ["npm", "ci", "--ignore-scripts"],
      audit: ["npm", "audit", "--json"],
      build: ["npm", "run", "build:browser"],
      buildOverlay: ["npx", "--no-install", "rspack", "build", "-c", "rspack.codebax.config.js"],
    };
  }
  throw new Error("refusing: no package-lock.json or pnpm-lock.yaml for a frozen install");
}
