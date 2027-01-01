import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BUILD_REVISION_ENV,
  decodeStamp,
  encodeStamp,
  footerText,
  resolveStamp,
  shortRevision,
  UNKNOWN_STAMP,
} from "./buildStamp.mjs";
import { SETS } from "./sets.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const gitOf =
  (head, status = "") =>
  (args) =>
    args[0] === "rev-parse" ? `${head}\n` : status;

test("shortRevision accepts 12 lower-case hex, shortens 40, and rejects everything else", () => {
  assert.equal(shortRevision("0123456789ab"), "0123456789ab");
  assert.equal(shortRevision(SHA), "0123456789ab");
  for (const bad of [
    "",
    "0123456789A B",
    "0123456789AB",
    "0123456789a",
    "0123456789abc",
    `${SHA}0`,
    "g123456789ab",
    " 0123456789ab",
    null,
    undefined,
    12,
  ])
    assert.equal(shortRevision(bad), null, String(bad));
});

test("encodeStamp writes the 12-hex form and the dirty marker; an invalid revision throws", () => {
  assert.equal(encodeStamp(SHA, false), "0123456789ab");
  assert.equal(encodeStamp(SHA, true), "0123456789ab+dirty");
  assert.throws(() => encodeStamp("nope", false));
});

test("decodeStamp round-trips and treats anything malformed as missing", () => {
  assert.deepEqual(decodeStamp("0123456789ab"), { revision: "0123456789ab", dirty: false });
  assert.deepEqual(decodeStamp("0123456789ab+dirty"), { revision: "0123456789ab", dirty: true });
  for (const bad of [
    "",
    "__BUILD__",
    "unknown",
    "0123456789ab+clean",
    "0123456789ab +dirty",
    "0123456789AB",
    SHA,
    undefined,
    null,
    "<b>x</b>",
  ])
    assert.equal(decodeStamp(bad), null, String(bad));
});

test("resolveStamp: clean checkout gives the 12-hex HEAD; modified tracked files add +dirty", () => {
  assert.equal(resolveStamp({ env: {}, git: gitOf(SHA) }), "0123456789ab");
  assert.equal(resolveStamp({ env: {}, git: gitOf(SHA, " M tools/mobile-reader/build.mjs\n") }), "0123456789ab+dirty");
});

test("resolveStamp asks git for tracked changes only", () => {
  const calls = [];
  resolveStamp({
    env: {},
    git: (a) => {
      calls.push(a);
      return a[0] === "rev-parse" ? SHA : "";
    },
  });
  assert.deepEqual(calls, [
    ["rev-parse", "HEAD"],
    ["status", "--porcelain", "--untracked-files=no"],
  ]);
});

test("resolveStamp: the override wins, is shortened, and is validated (invalid throws)", () => {
  const git = () => assert.fail("git must not be consulted");
  assert.equal(resolveStamp({ env: { [BUILD_REVISION_ENV]: "abcdefabcdef" }, git }), "abcdefabcdef");
  assert.equal(resolveStamp({ env: { [BUILD_REVISION_ENV]: SHA }, git }), "0123456789ab");
  for (const bad of ["ABCDEFABCDEF", "abc", `${SHA}00`, "abcdefabcdef\n"])
    assert.throws(() => resolveStamp({ env: { [BUILD_REVISION_ENV]: bad }, git }), /CBX_BUILD_REVISION is invalid/);
});

test("resolveStamp: an empty override is no override", () => {
  assert.equal(resolveStamp({ env: { [BUILD_REVISION_ENV]: "" }, git: gitOf(SHA) }), "0123456789ab");
});

test("resolveStamp: no usable git or an unparseable HEAD is unknown, never invented", () => {
  assert.equal(
    resolveStamp({
      env: {},
      git: () => {
        throw new Error("not a git repository");
      },
    }),
    UNKNOWN_STAMP,
  );
  assert.equal(resolveStamp({ env: {}, git: gitOf("HEAD") }), UNKNOWN_STAMP);
});

test("footerText: one line with the reader build and every data revision", () => {
  assert.equal(footerText("0123456789ab", SETS), "Reader build 0123456789ab · mitt 6b41670516ed · tomli 36ef51d6a5a5");
  assert.equal(
    footerText("0123456789ab+dirty", SETS),
    "Reader build 0123456789ab +dirty · mitt 6b41670516ed · tomli 36ef51d6a5a5",
  );
});

test("footerText: a missing or malformed stamp says unknown; a bad data revision says unknown", () => {
  for (const bad of [undefined, null, "", "__BUILD__", "0123456789AB", "<i>x</i>"])
    assert.equal(footerText(bad, SETS), "Reader build unknown · mitt 6b41670516ed · tomli 36ef51d6a5a5", String(bad));
  assert.equal(footerText("0123456789ab", [{ id: "x", revision: "nope" }]), "Reader build 0123456789ab · x unknown");
});
