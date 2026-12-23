import { closeSync, openSync, rmSync } from "node:fs";

// Exclusive ownership of the fixed-name probe files written into the real tree by seeded.test.mjs (CIB-38). A probe path is
// claimed with O_EXCL ("wx") before it is tracked, so a file that already exists is never written, overwritten or removed:
// the claim throws and nothing is tracked. Only paths this registry created are ever removed.

export const realFs = { openSync, closeSync, rmSync };

export function createProbeRegistry(fs = realFs) {
  const owned = new Set();
  const registry = {
    /** Create `file` exclusively and track it. Throws if it exists (already present, symlink, directory) or cannot be created. */
    claim(file) {
      let fd;
      try {
        fd = fs.openSync(file, "wx");
      } catch (error) {
        if (error?.code === "EEXIST")
          throw new Error(`refusing to use probe path ${file}: it already exists and was not created by this run`, {
            cause: error,
          });
        throw error;
      }
      fs.closeSync(fd);
      owned.add(file);
    },
    /** Remove `file` only if this registry claimed it; returns whether it was removed. */
    release(file) {
      if (!owned.delete(file)) return false;
      fs.rmSync(file, { force: true });
      return true;
    },
    releaseAll() {
      for (const file of [...owned]) registry.release(file);
    },
    owned: () => [...owned],
  };
  return registry;
}
