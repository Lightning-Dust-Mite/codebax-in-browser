import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { declaredLicence } from "./licence-refresh.mjs";
import {
  check,
  checkRepo,
  evaluateExpression,
  loadJson,
  parseLockfile,
  productionClosure,
  validateAllowlist,
} from "./licences.mjs";

// Each test names the one-line mutation of licences.mjs that turns it red, derived by hand (not by running a mutation tool).

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const ALLOWED = new Set(["MIT", "ISC", "BSD-3-Clause"]);
const ALLOW = {
  licences: [
    { id: "MIT", rationale: "r" },
    { id: "ISC", rationale: "r" },
  ],
  packages: [],
};
const lock = (entries) => new Map(Object.entries(entries));
const snap = (entries) => ({ packages: entries });

test("parseLockfile reads quoted and unquoted keys from every document and keeps integrity", () => {
  const text = [
    "---",
    "lockfileVersion: '9.0'",
    "packages:",
    "",
    "  '@scope/a@1.0.0':",
    "    resolution: {integrity: sha512-AAA=}",
    "    cpu: [x64]",
    "",
    "snapshots:",
    "  'not-a-package@1.0.0': {}",
    "---",
    "lockfileVersion: '9.0'",
    "importers:",
    "  .:",
    "    dependencies: {}",
    "packages:",
    "  b@2.0.0:",
    "    resolution: {integrity: sha512-BBB=}",
    "  c@3.0.0:",
    "    resolution: {tarball: https://x/y.tgz}",
    "",
  ].join("\n");
  assert.deepEqual(
    [...parseLockfile(text)],
    [
      ["@scope/a@1.0.0", "sha512-AAA="],
      ["b@2.0.0", "sha512-BBB="],
      ["c@3.0.0", null],
    ],
  );
  // Red if: the `---` reset is dropped and the second document is not entered, `snapshots:` is treated as packages, or the
  // integrity regex is anchored to the wrong field.
});

test("evaluateExpression: OR needs one allowed side, AND needs both, AND binds tighter than OR", () => {
  assert.equal(evaluateExpression("MIT", ALLOWED).ok, true);
  assert.equal(evaluateExpression("GPL-3.0", ALLOWED).ok, false);
  assert.equal(evaluateExpression("(MIT OR GPL-3.0)", ALLOWED).ok, true); // red if `v || r` becomes `v && r`
  assert.equal(evaluateExpression("MIT AND GPL-3.0", ALLOWED).ok, false); // red if `v && r` becomes `v || r`
  assert.equal(evaluateExpression("MIT AND ISC", ALLOWED).ok, true);
  assert.equal(evaluateExpression("MIT OR GPL-3.0 AND GPL-2.0", ALLOWED).ok, true); // red if parsed left to right: (MIT OR GPL-3.0) AND GPL-2.0
  assert.equal(evaluateExpression("GPL-3.0 AND MIT OR ISC", ALLOWED).ok, true);
  assert.equal(evaluateExpression("(GPL-3.0 OR MIT) AND GPL-2.0", ALLOWED).ok, false); // red if parentheses are ignored
});

test("evaluateExpression fails closed on missing, unknown or unparseable licences", () => {
  for (const bad of [
    undefined,
    null,
    "",
    "  ",
    "UNKNOWN",
    "SEE LICENSE IN LICENSE",
    "MIT WITH LLVM-exception",
    "MIT or ISC",
    "MIT OR",
    "(MIT",
    "MIT)",
    "MIT ISC",
    "AND",
    "MIT; rm",
    "MIT/ISC",
  ]) {
    const r = evaluateExpression(bad, ALLOWED);
    assert.equal(r.ok, false, `${JSON.stringify(bad)} must fail`);
    assert.notEqual(r.reason, "");
  }
  // Red if: the empty/null guard is removed (null passes `.trim`), unknown identifiers default to allowed, the token charset
  // check is loosened, trailing tokens are ignored (`pos !== tokens.length`), or lower-case `or` is accepted as an operator.
});

test("evaluateExpression is case-sensitive on identifiers", () => {
  assert.equal(evaluateExpression("mit", ALLOWED).ok, false); // red if the set lookup is lower-cased
});

test("check passes a consistent tree and reports nothing stale", () => {
  const r = check(
    lock({ "a@1.0.0": "i1", "b@1.0.0": "i2" }),
    snap({
      "a@1.0.0": { licence: "MIT", integrity: "i1" },
      "b@1.0.0": { licence: "(MIT OR GPL-3.0)", integrity: "i2" },
    }),
    ALLOW,
  );
  assert.deepEqual(r, { problems: [], stale: ["licence ISC"] });
});

test("check: a non-allowlisted licence fails and names the package", () => {
  const r = check(lock({ "a@1.0.0": "i1" }), snap({ "a@1.0.0": { licence: "MPL-2.0", integrity: "i1" } }), ALLOW);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0] ?? "", /^a@1\.0\.0: licence "MPL-2\.0" not allowlisted/); // red if evaluateExpression results are not pushed
});

test("check: a missing or null declared licence fails", () => {
  const r = check(
    lock({ "a@1.0.0": "i1", "b@1.0.0": "i2" }),
    snap({ "a@1.0.0": { licence: null, integrity: "i1" }, "b@1.0.0": { integrity: "i2" } }),
    ALLOW,
  );
  assert.equal(r.problems.length, 2);
  assert.match(r.problems.join("\n"), /a@1\.0\.0: missing licence/);
  assert.match(r.problems.join("\n"), /b@1\.0\.0: missing licence/);
});

test("check: a lockfile package absent from the snapshot fails", () => {
  const r = check(
    lock({ "a@1.0.0": "i1", "new@2.0.0": "i9" }),
    snap({ "a@1.0.0": { licence: "MIT", integrity: "i1" } }),
    ALLOW,
  );
  assert.match(r.problems.join("\n"), /new@2\.0\.0: no entry in licence-snapshot\.json/); // red if absent packages are skipped
});

test("check: a snapshot bound to a different integrity (changed tarball, same version) fails", () => {
  const r = check(lock({ "a@1.0.0": "NEW" }), snap({ "a@1.0.0": { licence: "MIT", integrity: "OLD" } }), ALLOW);
  assert.match(r.problems.join("\n"), /a@1\.0\.0: snapshot integrity differs/); // red if the integrity comparison is removed
});

test("check: a snapshot entry with no lockfile package fails", () => {
  const r = check(lock({}), snap({ "gone@1.0.0": { licence: "MIT", integrity: "i" } }), ALLOW);
  assert.match(r.problems.join("\n"), /gone@1\.0\.0: snapshot entry has no lockfile package/);
});

test("check: a lockfile package without integrity (git/tarball) fails even with a snapshot entry", () => {
  const r = check(lock({ "g@1.0.0": null }), snap({ "g@1.0.0": { licence: "MIT", integrity: null } }), ALLOW);
  assert.match(r.problems.join("\n"), /g@1\.0\.0: no integrity in the lockfile/); // red if null === null is accepted as bound
});

test("check: a package exception applies only to the exact version and declared licence, and must be used", () => {
  const exception = {
    name: "x",
    version: "1.0.0",
    licence: "MPL-2.0",
    scope: "build-time-only",
    rationale: "reviewed by owner",
  };
  const allow = { ...ALLOW, packages: [exception] };
  const ok = check(lock({ "x@1.0.0": "i" }), snap({ "x@1.0.0": { licence: "MPL-2.0", integrity: "i" } }), allow);
  assert.deepEqual(ok.problems, []);
  const changed = check(lock({ "x@1.0.0": "i" }), snap({ "x@1.0.0": { licence: "GPL-3.0", integrity: "i" } }), allow);
  assert.match(
    changed.problems.join("\n"),
    /package exception covers licence "MPL-2\.0" but the snapshot declares "GPL-3\.0"/,
  ); // red if licence equality is dropped
  const bump = check(lock({ "x@1.0.1": "i" }), snap({ "x@1.0.1": { licence: "MPL-2.0", integrity: "i" } }), allow);
  assert.match(bump.problems.join("\n"), /x@1\.0\.1: licence "MPL-2\.0" not allowlisted/); // red if exceptions match by name only
  const unused = check(lock({}), snap({}), allow);
  assert.ok(unused.stale.includes("package x@1.0.0"));
});

test("check: allowlist entries that nothing uses are reported stale", () => {
  const r = check(lock({ "a@1.0.0": "i" }), snap({ "a@1.0.0": { licence: "MIT", integrity: "i" } }), ALLOW);
  assert.deepEqual(r.stale, ["licence ISC"]); // red if usedLicences is never filled
});

test("validateAllowlist requires a rationale and rejects duplicates", () => {
  assert.deepEqual(validateAllowlist(ALLOW), []);
  assert.match(validateAllowlist({ licences: [{ id: "MIT" }] }).join("\n"), /licence MIT: rationale is required/);
  assert.match(validateAllowlist({ licences: [{ id: "MIT", rationale: "  " }] }).join("\n"), /rationale is required/);
  assert.match(
    validateAllowlist({
      licences: [
        { id: "MIT", rationale: "a" },
        { id: "MIT", rationale: "b" },
      ],
    }).join("\n"),
    /duplicate licence entry MIT/,
  );
  assert.match(
    validateAllowlist({ licences: [], packages: [{ name: "x", version: "1", licence: "MPL-2.0" }] }).join("\n"),
    /rationale is required/,
  );
  assert.match(
    validateAllowlist({ licences: [], packages: [{ name: "x", version: "1", rationale: "r" }] }).join("\n"),
    /name, version and licence are required/,
  );
  assert.match(validateAllowlist(null).join("\n"), /not an object/);
});

test("an allowlist without rationale makes the whole check fail even when every licence is allowed", () => {
  const r = check(lock({ "a@1.0.0": "i" }), snap({ "a@1.0.0": { licence: "MIT", integrity: "i" } }), {
    licences: [{ id: "MIT" }],
    packages: [],
  });
  assert.equal(r.problems.length, 1); // red if check() does not start from validateAllowlist()
});

test("declaredLicence normalises registry licence fields and returns null for anything else", () => {
  assert.equal(declaredLicence({ license: "MIT" }), "MIT");
  assert.equal(declaredLicence({ license: { type: "ISC", url: "x" } }), "ISC");
  assert.equal(declaredLicence({ licenses: [{ type: "MIT" }, { type: "Apache-2.0" }] }), "(MIT OR Apache-2.0)");
  assert.equal(declaredLicence({}), null);
  assert.equal(declaredLicence({ license: {} }), null);
  assert.equal(declaredLicence({ licenses: [{ url: "x" }] }), null);
});

const MPL = (name, over = {}) => ({
  name,
  version: "1.0.0",
  licence: "MPL-2.0",
  scope: "build-time-only",
  rationale: "founder conditional approval",
  ...over,
});
const mplSnap = (...names) =>
  snap(Object.fromEntries(names.map((n) => [`${n}@1.0.0`, { licence: "MPL-2.0", integrity: "i" }])));
const mplLock = (...names) => lock(Object.fromEntries(names.map((n) => [`${n}@1.0.0`, "i"])));

test("scoped MPL exception covers exactly the listed name@version and nothing else", () => {
  const allow = { ...ALLOW, packages: [MPL("lightningcss")] };
  assert.deepEqual(check(mplLock("lightningcss"), mplSnap("lightningcss"), allow).problems, []);
  const wide = check(
    mplLock("lightningcss", "lightningcss-darwin-x64", "other"),
    mplSnap("lightningcss", "lightningcss-darwin-x64", "other"),
    allow,
  );
  assert.equal(wide.problems.length, 2); // red if exceptions match by name prefix/includes or by licence alone (a second MPL-2.0 package would pass)
  assert.match(wide.problems.join("\n"), /lightningcss-darwin-x64@1\.0\.0: licence "MPL-2\.0" not allowlisted/);
  assert.match(wide.problems.join("\n"), /other@1\.0\.0: licence "MPL-2\.0" not allowlisted/);
});

test("build-time-only exception fails when the package is reachable from a production dependency", () => {
  const allow = { ...ALLOW, packages: [MPL("lightningcss")] };
  const l = mplLock("lightningcss");
  const s = mplSnap("lightningcss");
  assert.deepEqual(check(l, s, allow, new Set(["typescript@5.9.3"])).problems, []);
  const r = check(l, s, allow, new Set(["lightningcss@1.0.0"]));
  assert.match(
    r.problems.join("\n"),
    /lightningcss@1\.0\.0: exception is build-time-only but the package is reachable from a production dependency/,
  ); // red if the scope check is removed
  const unscoped = { ...ALLOW, packages: [MPL("lightningcss", { scope: undefined })] };
  assert.match(check(l, s, unscoped, new Set(["lightningcss@1.0.0"])).problems.join("\n"), /scope is required/); // red if scope becomes optional again: an unscoped exception would skip the reachability check
});

test("an exception with an unknown scope is rejected", () => {
  assert.match(
    validateAllowlist({ licences: [], packages: [MPL("x", { scope: "dev" })] }).join("\n"),
    /scope is required and must be "build-time-only" \(got "dev"\)/,
  );
});

const LOCK = [
  "lockfileVersion: '9.0'",
  "importers:",
  "  .:",
  "    devDependencies:",
  "      tool:",
  "        specifier: 1.0.0",
  "        version: 1.0.0(peer@1.0.0)",
  "  apps/a:",
  "    dependencies:",
  "      '@s/lib':",
  "        specifier: 2.0.0",
  "        version: 2.0.0",
  "    devDependencies:",
  "      other:",
  "        specifier: 3.0.0",
  "        version: 3.0.0",
  "packages:",
  "  tool@1.0.0:",
  "    resolution: {integrity: x}",
  "snapshots:",
  "  tool@1.0.0(peer@1.0.0):",
  "    dependencies:",
  "      devonly: 1.0.0",
  "  '@s/lib@2.0.0':",
  "    dependencies:",
  "      mid: 1.0.0(peer@1.0.0)",
  "  mid@1.0.0(peer@1.0.0):",
  "    optionalDependencies:",
  "      leaf: 1.0.0",
  "  leaf@1.0.0: {}",
  "  devonly@1.0.0: {}",
  "  other@3.0.0: {}",
  "",
].join("\n");

test("productionClosure follows dependencies and optionalDependencies from importer dependencies, not devDependencies", () => {
  assert.deepEqual([...productionClosure(LOCK)].sort(), ["@s/lib@2.0.0", "leaf@1.0.0", "mid@1.0.0"]);
  // Red if: importer devDependencies become roots (tool/devonly/other appear), optionalDependencies edges are not followed
  // (leaf missing), peer suffixes are not stripped (mid is lost), or the walk stops at the roots.
});

test("real tree: lightningcss is build-time only and every MPL-2.0 package is covered by a scoped exception", () => {
  const text = readFileSync(`${ROOT}/pnpm-lock.yaml`, "utf8");
  const prod = productionClosure(text);
  assert.ok(
    prod.size > 0 && prod.has("typescript@5.9.3"),
    "the closure must find the production dependency (guards against an empty walk)",
  );
  assert.equal(prod.has("lightningcss@1.33.0"), false);
  // The parser can reach lightningcss when devDependencies are promoted to roots, so the negative above is not a parsing blind spot.
  assert.equal(
    productionClosure(text.replaceAll("devDependencies:", "dependencies:")).has("lightningcss@1.33.0"),
    true,
  );
  const dir = `${ROOT}/tools/quality-gates`;
  const mpl = Object.entries(loadJson(`${dir}/licence-snapshot.json`).packages).filter(([, v]) =>
    v.licence?.includes("MPL"),
  );
  const allow = loadJson(`${dir}/licence-allowlist.json`);
  assert.ok(mpl.length >= 13);
  assert.equal(
    allow.licences.some((e) => e.id.includes("MPL")),
    false,
    "MPL-2.0 must never be on the general allowlist",
  );
  const covered = new Set(
    allow.packages
      .filter((e) => e.licence === "MPL-2.0" && e.scope === "build-time-only")
      .map((e) => `${e.name}@${e.version}`),
  );
  assert.deepEqual(
    mpl.map(([k]) => k).filter((k) => !covered.has(k)),
    [],
  );
  // The founder's decision is exactly these 12 packages at exactly 1.33.0: any widening (another name, another version, a
  // 13th entry) fails here. Red if an entry is added, renamed or re-versioned in licence-allowlist.json.
  assert.deepEqual(
    [...covered].sort(),
    [
      "lightningcss-android-arm64",
      "lightningcss-darwin-arm64",
      "lightningcss-darwin-x64",
      "lightningcss-freebsd-x64",
      "lightningcss-linux-arm-gnueabihf",
      "lightningcss-linux-arm64-gnu",
      "lightningcss-linux-arm64-musl",
      "lightningcss-linux-x64-gnu",
      "lightningcss-linux-x64-musl",
      "lightningcss-win32-arm64-msvc",
      "lightningcss-win32-x64-msvc",
      "lightningcss",
    ]
      .map((n) => `${n}@1.33.0`)
      .concat("axe-core@4.14.1")
      .sort(),
  );
  assert.equal(allow.packages.length, 13);
  for (const e of allow.packages) {
    const date = e.name === "axe-core" ? "2026-12-10" : "2026-12-04";
    assert.match(e.rationale, new RegExp(`${date}.*not owner-merge approval`));
  }
  assert.equal(prod.has("axe-core@4.14.1"), false, "axe-core must stay out of the production dependency closure");
  const axe = allow.packages.find((e) => e.name === "axe-core");
  assert.equal(axe.scope, "build-time-only");
  assert.equal(axe.licence, "MPL-2.0");
});

test("axe-core exception is exact: another version, another MPL package or a production reach still FAIL", () => {
  const allow = { ...ALLOW, packages: [MPL("axe-core", { version: "4.14.1" })] };
  const lk = (...ids) => lock(Object.fromEntries(ids.map((n) => [n, "i"])));
  const sn = (...ids) => snap(Object.fromEntries(ids.map((n) => [n, { licence: "MPL-2.0", integrity: "i" }])));
  assert.deepEqual(check(lk("axe-core@4.14.1"), sn("axe-core@4.14.1"), allow).problems, []);
  const bump = check(lk("axe-core@4.14.2"), sn("axe-core@4.14.2"), allow);
  assert.match(bump.problems.join("\n"), /axe-core@4\.14\.2: licence "MPL-2\.0" not allowlisted/); // red if matched by name only
  const other = check(lk("axe-core@4.14.1", "other-mpl@1.0.0"), sn("axe-core@4.14.1", "other-mpl@1.0.0"), allow);
  assert.equal(other.problems.length, 1);
  assert.match(other.problems[0], /other-mpl@1\.0\.0: licence "MPL-2\.0" not allowlisted/); // red if any MPL-2.0 passes
  const prod = check(lk("axe-core@4.14.1"), sn("axe-core@4.14.1"), allow, new Set(["axe-core@4.14.1"]));
  assert.match(
    prod.problems.join("\n"),
    /axe-core@4\.14\.1: exception is build-time-only but the package is reachable from a production dependency/,
  ); // red if scope enforcement is removed
});

test("real tree: lockfile, snapshot and allowlist are consistent and every licence is allowlisted", () => {
  const r = checkRepo(ROOT);
  assert.ok(r.count > 100, "the lockfile parser must find the packages (guards against parsing zero)");
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.stale, []);
});
