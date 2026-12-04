import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { declaredLicence } from "./licence-refresh.mjs";
import { check, checkRepo, evaluateExpression, parseLockfile, validateAllowlist } from "./licences.mjs";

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
  const exception = { name: "x", version: "1.0.0", licence: "MPL-2.0", rationale: "reviewed by owner" };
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

test("real tree: lockfile, snapshot and allowlist are consistent; only licence decisions may be outstanding", () => {
  const r = checkRepo(ROOT);
  assert.ok(r.count > 100, "the lockfile parser must find the packages (guards against parsing zero)");
  // Structural problems (missing/stale/integrity/rationale/no-integrity) are always failures. A "not allowlisted" licence is a
  // pending human decision: `node tools/quality-gates/licences.mjs` reports it and exits 1, but this test does not pin which
  // licences those are, so recording a decision in licence-allowlist.json needs no test edit.
  const structural = r.problems.filter((p) => !/: licence "[^"]+" not allowlisted/.test(p));
  assert.deepEqual(structural, []);
  assert.deepEqual(r.stale, []);
});
