// The CodeBax overlay (CIB-22, ADR 0003 addendum): our own engine entry, read-only snapshot file system, rspack config and
// tsconfig, copied into the pinned Pyright checkout and built INSTEAD of upstream's `build:browser` entry (worker.ts,
// BrowserFileSystem, browserConnection). Nothing is copied unless the checkout is at the pinned commit.
import fs from "node:fs";
import path from "node:path";
import { assertPinnedCommit, describeFile, type ManifestFile } from "./manifest.ts";

/** Overlay source (relative to the overlay directory) and where it lands (relative to the checkout root). */
export const OVERLAY_FILES: readonly { from: string; to: string }[] = [
  { from: "snapshotFileSystem.ts", to: "packages/pyright-internal/src/codebax/snapshotFileSystem.ts" },
  { from: "paths.ts", to: "packages/pyright-internal/src/codebax/paths.ts" },
  { from: "codebaxEngine.ts", to: "packages/pyright-internal/src/codebax/codebaxEngine.ts" },
  { from: "rspack.codebax.config.js", to: "packages/pyright/rspack.codebax.config.js" },
  { from: "tsconfig.codebax.json", to: "packages/pyright/tsconfig.codebax.json" },
];

/** Where the codebax rspack config writes, relative to `packages/pyright` (its `output.path`). */
export const OVERLAY_OUTPUT_DIR = "dist/codebax";

/**
 * Copies the overlay into `checkoutRoot` and returns the sha256 description of every overlay source (sorted by path).
 * `headCommit` is the checkout's `git rev-parse HEAD`; anything but the pinned commit throws before any file is written.
 * An overlay file never replaces a file of the checkout.
 */
export function applyOverlay(checkoutRoot: string, headCommit: string, overlayDir: string): ManifestFile[] {
  assertPinnedCommit(headCommit);
  for (const { to } of OVERLAY_FILES) {
    if (fs.lstatSync(path.join(checkoutRoot, to), { throwIfNoEntry: false })) {
      throw new Error(`refusing: overlay would overwrite ${to}`); // lstat: a dangling symlink counts as present
    }
  }
  for (const { from, to } of OVERLAY_FILES) {
    const dest = path.join(checkoutRoot, to);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(overlayDir, from), dest, fs.constants.COPYFILE_EXCL);
  }
  return OVERLAY_FILES.map(({ from }) => describeFile(overlayDir, from)).sort((a, b) => (a.path < b.path ? -1 : 1));
}
