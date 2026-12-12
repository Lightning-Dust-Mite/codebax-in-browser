// CIB-144: the golden harness never touches other sessions' ports (9333, 9339, 9340, 3333, 9350), including through its defaults.
import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "./cli.mjs";
import { FORBIDDEN_PORTS } from "./g2.mjs";

const FIVE = [9333, 9339, 9340, 3333, 9350];

test("every forbidden port is in the harness guard", () => {
  for (const p of FIVE) assert.ok(FORBIDDEN_PORTS.has(p), `port ${p}`);
});

test("--port rejects each forbidden port", () => {
  for (const p of FIVE) assert.throws(() => parseArgs(["--port", String(p)]), /not allowed/, `port ${p}`);
});

test("the default is not a forbidden port", () => {
  const { port } = parseArgs([]);
  assert.ok(port === null || !FORBIDDEN_PORTS.has(port), `default port ${port}`);
});

test("an allowed port is accepted", () => {
  assert.equal(parseArgs(["--port", "9820"]).port, 9820);
});
