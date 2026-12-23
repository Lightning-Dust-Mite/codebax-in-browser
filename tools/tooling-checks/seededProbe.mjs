import { closeSync, fstatSync, ftruncateSync, lstatSync, openSync, rmSync, writeSync } from "node:fs";

// Exclusive ownership of the fixed-name probe files written into the real tree by seeded.test.mjs (CIB-38).
//
// A probe path is claimed with O_EXCL ("wx") before it is tracked, so a file that already exists is never written, overwritten
// or removed: the claim throws and nothing is tracked. The claimed file's identity (device and inode) is recorded and its
// descriptor is kept open. Then:
//  - writes go through the claimed descriptor, never by path, so a file that replaced the probe is never written;
//  - verify() fails closed when the path no longer names the claimed file, and the caller runs it before and after each tool
//    run so a verdict is never read from a replacement;
//  - release() removes the path only while it still names the claimed file; a replacement is preserved and reported.
// Residual limit: the identity check and the removal are two system calls, so a replacement landing between them can still be
// removed. Node has no unlink-by-identity. The window is microseconds and the probes live in a checkout this run owns.

export const realFs = { openSync, closeSync, fstatSync, lstatSync, ftruncateSync, writeSync, rmSync };

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

export function createProbeRegistry(fs = realFs) {
  const owned = new Map(); // path -> { fd, dev, ino }
  const preserved = [];

  const stillOurs = (file) => {
    const entry = owned.get(file);
    if (!entry) return false;
    try {
      const now = fs.lstatSync(file);
      return sameFile(now, entry) && !now.isSymbolicLink?.();
    } catch {
      return false;
    }
  };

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
      const { dev, ino } = fs.fstatSync(fd);
      owned.set(file, { fd, dev, ino });
    },
    /** Replace the content of the claimed file through its descriptor. Throws if `file` is not claimed or the path changed. */
    write(file, content) {
      registry.verify(file);
      const { fd } = owned.get(file);
      fs.ftruncateSync(fd, 0);
      fs.writeSync(fd, content, 0);
    },
    /** Throws unless `file` is claimed and the path still names the claimed file. Run before and after every tool run. */
    verify(file) {
      if (!owned.has(file)) throw new Error(`probe path ${file} is not claimed by this run`);
      if (!stillOurs(file))
        throw new Error(`probe path ${file} no longer names the file this run created; refusing to continue`);
    },
    /** Remove `file` only if it still names the claimed file. A replacement is left in place and recorded. */
    release(file) {
      const entry = owned.get(file);
      if (!entry) return false;
      const ours = stillOurs(file);
      owned.delete(file);
      try {
        fs.closeSync(entry.fd);
      } catch {
        // descriptor already gone; nothing to release
      }
      if (!ours) {
        preserved.push(file);
        return false;
      }
      fs.rmSync(file, { force: true });
      return true;
    },
    releaseAll() {
      for (const file of [...owned.keys()]) registry.release(file);
    },
    owned: () => [...owned.keys()],
    /** Paths left in place on release because they no longer named the claimed file. */
    preserved: () => [...preserved],
  };
  return registry;
}
