import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { tarGz } from "./tarball.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";

test("tarGz: one wrapper directory ending in the commit, every file under it with its exact bytes, valid checksums, two end blocks", () => {
  const tar = gunzipSync(tarGz(`repo-${SHA}`, { "src/a.ts": "export const a = 1;\n", "tsconfig.json": "{}" }));
  assert.equal(tar.length % 512, 0);
  const names = [];
  let at = 0;
  while (at + 512 <= tar.length && tar[at] !== 0) {
    const h = tar.subarray(at, at + 512);
    const name = h.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    const size = Number.parseInt(h.subarray(124, 135).toString("ascii"), 8);
    const stored = Number.parseInt(h.subarray(148, 154).toString("ascii"), 8);
    const copy = Buffer.from(h);
    copy.write("        ", 148, "ascii");
    assert.equal(
      copy.reduce((s, b) => s + b, 0),
      stored,
      `checksum of ${name}`,
    );
    names.push([name, h[156] === 0x35 ? "dir" : tar.subarray(at + 512, at + 512 + size).toString("utf8")]);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  assert.deepEqual(names, [
    [`repo-${SHA}/`, "dir"],
    [`repo-${SHA}/src/a.ts`, "export const a = 1;\n"],
    [`repo-${SHA}/tsconfig.json`, "{}"],
  ]);
  assert.ok(tar.subarray(at).every((b) => b === 0));
});

test("tarGz: a name longer than 100 bytes is refused rather than truncated", () => {
  assert.throws(() => tarGz(`r-${SHA}`, { [`${"a/".repeat(60)}x.ts`]: "x" }), /too long/);
});
