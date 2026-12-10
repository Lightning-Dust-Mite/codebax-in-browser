import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { makeFiles, manyFilesTarball } from "./cancelLoad.mjs";

const SHA = "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00";
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

// ---- tarball generator ----------------------------------------------------------------------------------------------------------------
test("makeFiles: deterministic in (count, bytesPerFile, seed), distinct per seed, exact sizes, unique short .ts paths", () => {
  const a = makeFiles({ count: 250, bytesPerFile: 300, seed: 7 });
  assert.deepEqual(a, makeFiles({ count: 250, bytesPerFile: 300, seed: 7 }));
  assert.notDeepEqual(a, makeFiles({ count: 250, bytesPerFile: 300, seed: 8 }));
  const names = Object.keys(a);
  assert.equal(names.length, 250);
  assert.ok(names.every((n) => /^src\/d\d\d\/f\d{5}\.ts$/.test(n)));
  assert.ok(
    Object.values(a).every((t) => Buffer.byteLength(t) === 300 && t.endsWith("\n") && !t.slice(0, -1).includes("\n")),
  );
  assert.ok(new Set(Object.values(a)).size === 250, "files differ from one another");
  assert.equal(new Set(names.map((n) => n.slice(4, 7))).size, 100, "spread over 100 directories");
});

test("makeFiles refuses a non-positive count and a tiny file size", () => {
  assert.throws(() => makeFiles({ count: 0, bytesPerFile: 100 }), /count/);
  assert.throws(() => makeFiles({ count: 1, bytesPerFile: 8 }), /bytesPerFile/);
});

test("manyFilesTarball: byte-identical for the same inputs and every file readable back under the wrapper directory", () => {
  const args = { root: `cancel-${SHA}`, count: 40, bytesPerFile: 200, seed: 3 };
  const gz = manyFilesTarball(args);
  assert.equal(sha256(gz), sha256(manyFilesTarball(args)));
  const tar = gunzipSync(gz);
  const files = makeFiles(args);
  let at = 512; // past the wrapper directory header
  let n = 0;
  while (tar[at] !== 0) {
    const name = tar
      .subarray(at, at + 100)
      .toString("utf8")
      .replace(/\0.*$/s, "");
    const size = Number.parseInt(tar.subarray(at + 124, at + 135).toString("ascii"), 8);
    assert.equal(tar.subarray(at + 512, at + 512 + size).toString("utf8"), files[name.slice(`cancel-${SHA}/`.length)]);
    at += 512 + Math.ceil(size / 512) * 512;
    n++;
  }
  assert.equal(n, 40);
  assert.ok(gz.length < tar.length, "the archive compresses, but nowhere near the 200x inflate-ratio cap");
  assert.ok(tar.length / gz.length < 50);
});
