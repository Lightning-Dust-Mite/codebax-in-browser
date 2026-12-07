// Unit tests of the extras loader. Run with: node --test tools/chrome-e2e/extras.test.mjs (harness.test.mjs imports this file).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { extraFiles, runPhaseExtras } from "./extras.mjs";

function dirWith(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cib-extras-"));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(d, name), text);
  return pathToFileURL(`${d}/`);
}

test("extraFiles lists .mjs files in name order and skips tests and other files", () => {
  const dir = dirWith({ "b.mjs": "", "a.mjs": "", "a.test.mjs": "", "c.txt": "" });
  assert.deepEqual(extraFiles(dir), ["a.mjs", "b.mjs"]);
});

test("runPhaseExtras runs each extra once, in order, with the same env", async () => {
  const dir = dirWith({
    "a.mjs": "export async function run(env) { env.log.push('a'); }",
    "b.mjs": "export async function run(env) { env.log.push('b'); }",
  });
  const env = { log: [], assertion: () => assert.fail("no failure expected") };
  assert.deepEqual(await runPhaseExtras(env, dir), ["a.mjs", "b.mjs"]);
  assert.deepEqual(env.log, ["a", "b"]);
});

test("an extra that throws, or has no run, is a FAILED assertion and the others still run", async () => {
  const dir = dirWith({
    "a.mjs": "export async function run() { throw new Error('boom'); }",
    "b.mjs": "export const nothing = 1;",
    "c.mjs": "export async function run(env) { env.log.push('c'); }",
  });
  const failures = [];
  const env = { log: [], assertion: (id, ok, detail) => failures.push([id, ok, String(detail)]) };
  assert.deepEqual(await runPhaseExtras(env, dir), ["c.mjs"]);
  assert.deepEqual(env.log, ["c"]);
  assert.deepEqual(
    failures.map(([id, ok]) => [id, ok]),
    [
      ["extra-a-ran", false],
      ["extra-b-ran", false],
    ],
  );
  assert.match(failures[0][2], /boom/);
});

test("an empty extras directory runs nothing", async () => {
  assert.deepEqual(await runPhaseExtras({ assertion: () => assert.fail("none") }, dirWith({})), []);
});

test("an extra that never finishes becomes a FAILED assertion naming the timeout, and the next extra still runs", async () => {
  const dir = dirWith({
    "a.mjs": "export function run() { return new Promise(() => {}); }",
    "b.mjs": "export async function run(env) { env.log.push('b'); }",
  });
  const failures = [];
  const env = { log: [], assertion: (id, ok, detail) => failures.push([id, ok, String(detail)]) };
  assert.deepEqual(await runPhaseExtras(env, dir, { timeoutMs: 50 }), ["b.mjs"]);
  assert.deepEqual(env.log, ["b"]);
  assert.equal(failures.length, 1);
  assert.deepEqual(failures[0].slice(0, 2), ["extra-a-ran", false]);
  assert.match(failures[0][2], /did not finish within 50 ms/);
});
