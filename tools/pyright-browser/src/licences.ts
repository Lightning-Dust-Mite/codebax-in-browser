// Licence texts shipped beside the overlay build (CIB-77). They land in `<out>/licences/`, OUTSIDE `<out>/bundle/`, so the bundle
// hash comparison, the manifest, the inspector and the engine gate (which only reads codebaxEngine.js and typeshed-stdlib.js) never see them.
import fs from "node:fs";
import path from "node:path";

/** Upstream licence files (relative to the pinned Pyright checkout) and their names under `<out>/licences/`. */
export const LICENCE_FILES: readonly { from: string; to: string }[] = [
  { from: "LICENSE.txt", to: "pyright-LICENSE.txt" },
  { from: "packages/pyright-internal/typeshed-fallback/LICENSE", to: "typeshed-LICENSE.txt" },
];

export const LICENCE_DIR = "licences";

/**
 * Copies each upstream licence text from `checkoutRoot` into `<outDir>/licences/`; returns the written paths relative to `outDir`.
 * Throws before writing anything if a source is missing, not a regular file, or empty.
 */
export function copyLicences(checkoutRoot: string, outDir: string): string[] {
  for (const { from } of LICENCE_FILES) {
    const st = fs.lstatSync(path.join(checkoutRoot, from), { throwIfNoEntry: false });
    if (!st?.isFile() || st.size === 0)
      throw new Error(`refusing: licence source ${from} is missing, empty or not a regular file`);
  }
  const dir = path.join(outDir, LICENCE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  return LICENCE_FILES.map(({ from, to }) => {
    fs.copyFileSync(path.join(checkoutRoot, from), path.join(dir, to));
    return `${LICENCE_DIR}/${to}`;
  });
}
