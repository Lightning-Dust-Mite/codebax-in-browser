import assert from "node:assert/strict";
import test from "node:test";
import { createProbeRegistry } from "./seededProbe.mjs";

// In-memory only: a mocked fs with inodes records every call. No real file is created, written or removed.
function mockFs(existing = {}, { shortBy = 0, failFstat = false } = {}) {
  let nextIno = 100;
  const paths = new Map(); // path -> ino
  const content = new Map(); // ino -> string
  const symlinks = new Set(); // inos that are symlinks
  const fds = new Map(); // fd -> ino
  const calls = [];
  const put = (file, text) => {
    const ino = nextIno++;
    paths.set(file, ino);
    content.set(ino, text);
    return ino;
  };
  for (const [file, text] of Object.entries(existing)) put(file, text);
  return {
    calls,
    /** Simulate another actor replacing the path with a different file. */
    replace(file, text, { symlink = false } = {}) {
      const ino = put(file, text);
      if (symlink) symlinks.add(ino);
    },
    drop(file) {
      paths.delete(file);
    },
    text: (file) => (paths.has(file) ? content.get(paths.get(file)) : undefined),
    has: (file) => paths.has(file),
    openFds: () => fds.size,
    openSync(file, flag) {
      calls.push(["open", file, flag]);
      if (flag !== "wx") throw new Error(`unexpected open flag ${flag}`);
      if (paths.has(file)) throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
      const fd = 3 + fds.size + nextIno;
      fds.set(fd, put(file, ""));
      return fd;
    },
    fstatSync(fd) {
      if (failFstat) throw Object.assign(new Error("EIO"), { code: "EIO" });
      return { dev: 1, ino: fds.get(fd) };
    },
    lstatSync(file) {
      calls.push(["lstat", file]);
      if (!paths.has(file)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      const ino = paths.get(file);
      return { dev: 1, ino, isSymbolicLink: () => symlinks.has(ino) };
    },
    ftruncateSync(fd) {
      calls.push(["ftruncate", fd]);
      content.set(fds.get(fd), "");
    },
    writeSync(fd, text, _position, _encoding) {
      calls.push(["write", fd]);
      const bytes = Buffer.byteLength(text, "utf8");
      if (shortBy) {
        content.set(fds.get(fd), text.slice(0, Math.max(0, text.length - shortBy)));
        return Math.max(0, bytes - shortBy);
      }
      content.set(fds.get(fd), text);
      return bytes;
    },
    closeSync(fd) {
      calls.push(["close", fd]);
      fds.delete(fd);
    },
    rmSync(file) {
      calls.push(["rm", file]);
      paths.delete(file);
    },
  };
}

const PROBE = "/repo/tools/bench/seededLintProbe.mjs";
const count = (fs, kind) => fs.calls.filter((c) => c[0] === kind).length;

test("claiming a path that already exists throws and never tracks, writes or removes it", () => {
  const fs = mockFs({ [PROBE]: "USER" });
  const reg = createProbeRegistry(fs);
  assert.throws(() => reg.claim(PROBE), /already exists and was not created by this run/);
  assert.deepEqual(reg.owned(), []);
  assert.equal(reg.release(PROBE), false);
  reg.releaseAll();
  assert.throws(() => reg.write(PROBE, "x"), /not claimed/);
  assert.equal(fs.text(PROBE), "USER");
  for (const kind of ["rm", "write", "ftruncate"]) assert.equal(count(fs, kind), 0, kind);
});

test("the claim is exclusive create, never an overwrite mode", () => {
  const fs = mockFs();
  createProbeRegistry(fs).claim(PROBE);
  assert.deepEqual(fs.calls[0], ["open", PROBE, "wx"]);
});

test("writes go through the claimed descriptor and replace the content", () => {
  const fs = mockFs();
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  reg.write(PROBE, "clean");
  reg.write(PROBE, "seeded");
  assert.equal(fs.text(PROBE), "seeded");
  assert.equal(count(fs, "write"), 2);
  assert.equal(count(fs, "ftruncate"), 2);
});

test("a file replacing the probe between the clean and seeded writes is never overwritten or removed", () => {
  const fs = mockFs();
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  reg.write(PROBE, "clean");
  fs.replace(PROBE, "USER");
  assert.throws(() => reg.write(PROBE, "seeded"), /no longer names the file this run created/);
  assert.equal(fs.text(PROBE), "USER");
  assert.equal(reg.release(PROBE), false);
  assert.equal(fs.text(PROBE), "USER", "replacement survives release");
  assert.equal(count(fs, "rm"), 0);
  assert.deepEqual(reg.preserved(), [PROBE]);
  assert.deepEqual(reg.owned(), []);
  assert.equal(fs.openFds(), 0, "descriptor closed");
});

test("a replacement during a tool run fails verification before and after, so no verdict is read from it", () => {
  const fs = mockFs();
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  reg.write(PROBE, "clean");
  reg.verify(PROBE);
  fs.replace(PROBE, "USER");
  assert.throws(() => reg.verify(PROBE), /no longer names the file this run created/);
});

test("exit handling (releaseAll) preserves a replacement and still removes untouched probes", () => {
  const taken = "/repo/tools/scorer/seededTypeProbe.ts";
  const fs = mockFs();
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  reg.claim(taken);
  reg.write(PROBE, "a");
  reg.write(taken, "b");
  fs.replace(taken, "USER");
  reg.releaseAll();
  assert.equal(fs.has(PROBE), false, "own untouched probe removed");
  assert.equal(fs.text(taken), "USER", "replacement preserved");
  assert.deepEqual(reg.preserved(), [taken]);
  assert.deepEqual(
    fs.calls.filter((c) => c[0] === "rm"),
    [["rm", PROBE]],
  );
  assert.equal(fs.openFds(), 0);
});

test("a probe removed by someone else is not removed again and verification fails", () => {
  const fs = mockFs();
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  fs.drop(PROBE);
  assert.throws(() => reg.verify(PROBE), /no longer names the file this run created/);
  assert.equal(reg.release(PROBE), false);
  assert.equal(count(fs, "rm"), 0);
});

test("a symlink put at the probe path counts as a replacement", () => {
  const fs = mockFs();
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  fs.replace(PROBE, "TARGET", { symlink: true });
  assert.throws(() => reg.write(PROBE, "x"), /no longer names/);
  assert.equal(reg.release(PROBE), false);
  assert.equal(fs.text(PROBE), "TARGET");
});

test("an untouched claimed probe is removed once; a second release does nothing", () => {
  const fs = mockFs({ "/repo/other.mjs": "USER" });
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  assert.equal(reg.release("/repo/other.mjs"), false);
  assert.equal(reg.release(PROBE), true);
  assert.equal(reg.release(PROBE), false);
  assert.deepEqual(
    fs.calls.filter((c) => c[0] === "rm"),
    [["rm", PROBE]],
  );
  assert.equal(fs.text("/repo/other.mjs"), "USER");
});

test("a non-EEXIST open failure is rethrown unchanged and nothing is tracked", () => {
  const boom = Object.assign(new Error("EACCES"), { code: "EACCES" });
  const reg = createProbeRegistry({
    openSync() {
      throw boom;
    },
    rmSync() {
      throw new Error("must not remove");
    },
  });
  assert.throws(() => reg.claim(PROBE), boom);
  assert.deepEqual(reg.owned(), []);
  reg.releaseAll();
});

test("a short write fails before any tool can run and names the byte counts", () => {
  const fs = mockFs({}, { shortBy: 3 });
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  assert.throws(() => reg.write(PROBE, "debugger;\n"), /short write to probe .* wrote 7 of 10 bytes/);
});

test("a complete multibyte write is accepted by comparing UTF-8 byte length, not character count", () => {
  const fs = mockFs();
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  const text = "export const s = '\u00e9\u4e2d\ud83d\ude00';\n";
  assert.ok(Buffer.byteLength(text, "utf8") > text.length);
  reg.write(PROBE, text);
  assert.equal(fs.text(PROBE), text);
});

test("a short write on a multibyte body is still rejected", () => {
  const fs = mockFs({}, { shortBy: 1 });
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  assert.throws(() => reg.write(PROBE, "\u4e2d\u6587\n"), /short write/);
});

test("if the claimed file cannot be identified the descriptor is closed, the path is left alone and nothing is tracked", () => {
  const fs = mockFs({}, { failFstat: true });
  const reg = createProbeRegistry(fs);
  assert.throws(() => reg.claim(PROBE), /EIO/);
  assert.deepEqual(reg.owned(), []);
  assert.equal(fs.openFds(), 0, "descriptor closed");
  assert.equal(count(fs, "rm"), 0, "unidentified path never removed");
  assert.equal(reg.release(PROBE), false);
  reg.releaseAll();
  assert.equal(count(fs, "rm"), 0);
  assert.ok(fs.has(PROBE), "the created file is left for its owner");
});
