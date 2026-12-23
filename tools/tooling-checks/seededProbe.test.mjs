import assert from "node:assert/strict";
import test from "node:test";
import { createProbeRegistry } from "./seededProbe.mjs";

// In-memory only: a mocked fs records every call. No real file is created, written or removed.
function mockFs(existing = []) {
  const files = new Set(existing);
  const calls = [];
  return {
    calls,
    files,
    openSync(file, flag) {
      calls.push(["open", file, flag]);
      if (flag === "wx" && files.has(file)) throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
      if (flag !== "wx") throw new Error(`unexpected open flag ${flag}`);
      files.add(file);
      return 7;
    },
    closeSync(fd) {
      calls.push(["close", fd]);
    },
    rmSync(file) {
      calls.push(["rm", file]);
      files.delete(file);
    },
  };
}

const PROBE = "/repo/tools/bench/seededLintProbe.mjs";

test("claiming a path that already exists throws and never tracks, writes or removes it", () => {
  const fs = mockFs([PROBE]);
  const reg = createProbeRegistry(fs);
  assert.throws(() => reg.claim(PROBE), /already exists and was not created by this run/);
  assert.deepEqual(reg.owned(), []);
  assert.equal(reg.release(PROBE), false);
  reg.releaseAll();
  assert.ok(fs.files.has(PROBE), "pre-existing file must survive");
  assert.deepEqual(
    fs.calls.filter((c) => c[0] === "rm" || c[0] === "close"),
    [],
  );
});

test("the claim is exclusive create, never an overwrite mode", () => {
  const fs = mockFs();
  createProbeRegistry(fs).claim(PROBE);
  assert.deepEqual(fs.calls[0], ["open", PROBE, "wx"]);
});

test("a claimed probe is tracked and removed once; an unclaimed path is never removed", () => {
  const fs = mockFs(["/repo/other.mjs"]);
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  assert.deepEqual(reg.owned(), [PROBE]);
  assert.equal(reg.release("/repo/other.mjs"), false);
  assert.equal(reg.release(PROBE), true);
  assert.equal(reg.release(PROBE), false);
  assert.deepEqual(
    fs.calls.filter((c) => c[0] === "rm"),
    [["rm", PROBE]],
  );
  assert.ok(fs.files.has("/repo/other.mjs"));
});

test("releaseAll removes only what this registry claimed, even after a collision on another path", () => {
  const taken = "/repo/tools/scorer/seededTypeProbe.ts";
  const fs = mockFs([taken]);
  const reg = createProbeRegistry(fs);
  reg.claim(PROBE);
  assert.throws(() => reg.claim(taken));
  reg.releaseAll();
  assert.ok(fs.files.has(taken));
  assert.ok(!fs.files.has(PROBE));
});

test("a non-EEXIST open failure is rethrown unchanged and nothing is tracked", () => {
  const boom = Object.assign(new Error("EACCES"), { code: "EACCES" });
  const reg = createProbeRegistry({
    openSync() {
      throw boom;
    },
    closeSync() {},
    rmSync() {
      throw new Error("must not remove");
    },
  });
  assert.throws(() => reg.claim(PROBE), boom);
  assert.deepEqual(reg.owned(), []);
  reg.releaseAll();
});
