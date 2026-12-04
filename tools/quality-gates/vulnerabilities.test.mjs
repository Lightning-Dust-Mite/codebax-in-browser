import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluate, loadJson, MAX_WAIVER_DAYS, parseReport, validateWaivers } from "./vulnerabilities.mjs";

// Reports below are small synthetic fixtures in the two supported shapes; no real audit result is claimed. Each test names the
// one-line mutation of vulnerabilities.mjs that turns it red, derived by hand.

const NOW = Date.parse("2026-12-04T00:00:00Z");
const waiver = (over = {}) => ({
  advisory: "GHSA-aaaa-bbbb-cccc",
  package: "left-pad",
  reason: "not reachable: dev-only tool, no untrusted input",
  owner: "founder",
  granted: "2026-12-01",
  expires: "2027-01-15",
  ...over,
});
const pnpmReport = (severity, over = {}) => ({
  advisories: {
    1: { id: 1, github_advisory_id: "GHSA-aaaa-bbbb-cccc", module_name: "left-pad", severity, title: "t", ...over },
  },
});
const npmReport = (severity) => ({
  vulnerabilities: {
    "left-pad": {
      via: [
        { source: 1, name: "left-pad", severity, title: "t", url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc" },
      ],
    },
    parent: { via: ["left-pad"] },
  },
});
const docOf = (...waivers) => ({ waivers });

test("parseReport reads the pnpm and npm shapes and ignores npm string references", () => {
  const expected = [{ id: "GHSA-aaaa-bbbb-cccc", pkg: "left-pad", severity: "high", title: "t" }];
  assert.deepEqual(parseReport(pnpmReport("high")), expected);
  assert.deepEqual(parseReport(npmReport("high")), expected); // red if string `via` entries are not skipped (would add a bogus row)
});

test("parseReport rejects shapes it does not know instead of reading them as empty", () => {
  for (const bad of [null, [], "x", {}, { metadata: {} }, { advisories: null }])
    assert.throws(() => parseReport(bad), /audit report|neither/);
  // Red if the final `throw` is replaced by `return out`: an unrecognised report would pass as "no advisories".
});

test("report counts that no listed advisory backs fail closed (truncated or misread report)", () => {
  const counted = (total, extra = {}) => ({ advisories: {}, metadata: { vulnerabilities: { total, ...extra } } });
  assert.throws(() => evaluate(counted(3), docOf(), NOW), /counts 3 total vulnerabilities but lists none/); // red if the cross-check is removed: empty list would pass
  assert.throws(() => evaluate(counted(0, { high: 2 }), docOf(), NOW), /counts 2 high vulnerabilities but lists none/);
  assert.throws(
    () => evaluate({ vulnerabilities: {}, metadata: { vulnerabilities: { critical: 1 } } }, docOf(), NOW),
    /critical/,
  );
  assert.throws(() => evaluate(counted("3"), docOf(), NOW), /not a count/);
  assert.throws(() => evaluate({ advisories: {}, metadata: { vulnerabilities: 5 } }, docOf(), NOW), /not an object/);
  assert.deepEqual(evaluate(counted(0, { high: 0, low: 0 }), docOf(), NOW).problems, []);
  const backed = { ...pnpmReport("high"), metadata: { vulnerabilities: { total: 1, high: 1 } } };
  assert.equal(evaluate(backed, docOf(), NOW).problems.length, 1); // still reports the advisory when counts agree
  const moreCounted = { ...pnpmReport("high"), metadata: { vulnerabilities: { total: 4, high: 1, low: 0 } } };
  assert.equal(evaluate(moreCounted, docOf(), NOW).problems.length, 1); // npm v7+ counts may exceed the listing; only "none listed" fails
});

test("an empty but recognised report passes", () => {
  assert.deepEqual(evaluate({ advisories: {} }, docOf(), NOW).problems, []);
  assert.deepEqual(evaluate({ vulnerabilities: {} }, docOf(), NOW).problems, []);
});

test("high and critical advisories fail without a waiver; moderate and below do not", () => {
  for (const s of ["high", "critical"]) assert.equal(evaluate(pnpmReport(s), docOf(), NOW).problems.length, 1, s); // red if BLOCKING loses either
  for (const s of ["moderate", "low", "info"]) assert.deepEqual(evaluate(pnpmReport(s), docOf(), NOW).problems, [], s); // red if BLOCKING gains one
  assert.equal(evaluate(npmReport("critical"), docOf(), NOW).problems.length, 1);
});

test("an unknown severity fails closed", () => {
  const r = evaluate(pnpmReport("catastrophic"), docOf(), NOW);
  assert.match(r.problems.join("\n"), /unknown severity "catastrophic"/); // red if the KNOWN check is removed (it would be skipped as non-blocking)
});

test("an active waiver for the exact advisory and package passes it and counts it as waived", () => {
  const r = evaluate(pnpmReport("high"), docOf(waiver()), NOW);
  assert.deepEqual(r.problems, []);
  assert.equal(r.waived.length, 1);
  assert.deepEqual(r.unusedWaivers, []);
});

test("a waiver for a different advisory or a different package does not cover the finding", () => {
  assert.equal(
    evaluate(pnpmReport("high"), docOf(waiver({ advisory: "GHSA-zzzz-zzzz-zzzz" })), NOW).problems.length,
    1,
  ); // red if matching ignores `advisory`
  assert.equal(evaluate(pnpmReport("high"), docOf(waiver({ package: "other" })), NOW).problems.length, 1); // red if matching ignores `package`
});

test("an expired waiver fails the gate and no longer covers the advisory", () => {
  const r = evaluate(pnpmReport("high"), docOf(waiver({ granted: "2026-09-01", expires: "2026-12-03" })), NOW);
  assert.match(r.problems.join("\n"), /expired on 2026-12-03/);
  assert.match(r.problems.join("\n"), /high advisory without an active waiver/); // red if the expiry comparison in `find` is removed
});

test("a waiver expiring exactly now is expired (boundary is exclusive)", () => {
  const r = evaluate(pnpmReport("high"), docOf(waiver({ expires: "2026-12-04" })), NOW);
  assert.ok(r.problems.length >= 1); // red if `<= now` becomes `< now`
  assert.match(r.problems.join("\n"), /expired on 2026-12-04/);
});

test("waivers need every field, valid dates, a bounded lifetime and a past grant date", () => {
  assert.deepEqual(validateWaivers(docOf(waiver()), NOW), []);
  for (const f of ["advisory", "package", "reason", "owner"]) {
    assert.match(validateWaivers(docOf(waiver({ [f]: " " })), NOW).join("\n"), new RegExp(`${f} is required`)); // red if the field loop drops one
  }
  assert.match(validateWaivers(docOf(waiver({ expires: "tomorrow" })), NOW).join("\n"), /YYYY-MM-DD/);
  assert.match(validateWaivers(docOf(waiver({ expires: "2026-02-30" })), NOW).join("\n"), /YYYY-MM-DD/);
  assert.match(
    validateWaivers(docOf(waiver({ granted: "2027-01-01", expires: "2027-02-01" })), NOW).join("\n"),
    /granted in the future/,
  );
  assert.match(
    validateWaivers(docOf(waiver({ granted: "2026-12-03", expires: "2026-12-03" })), NOW).join("\n"),
    /expires must be after granted/,
  );
  assert.match(validateWaivers({}, NOW).join("\n"), /needs a `waivers` array/);
});

test(`a waiver longer than ${MAX_WAIVER_DAYS} days is rejected, exactly ${MAX_WAIVER_DAYS} is accepted`, () => {
  assert.deepEqual(validateWaivers(docOf(waiver({ granted: "2026-12-01", expires: "2027-03-01" })), NOW), []); // 90 days
  assert.match(
    validateWaivers(docOf(waiver({ granted: "2026-12-01", expires: "2027-03-02" })), NOW).join("\n"),
    /maximum is 90/,
  ); // red if `>` becomes `>=` or the limit is removed
});

test("an invalid waiver fails the gate even when the advisory is otherwise covered", () => {
  const r = evaluate(pnpmReport("high"), docOf(waiver({ reason: "" })), NOW);
  assert.match(r.problems.join("\n"), /reason is required/); // red if evaluate() does not start from validateWaivers()
});

test("a waiver no advisory uses is reported unused", () => {
  const r = evaluate(pnpmReport("low"), docOf(waiver()), NOW);
  assert.deepEqual(r.unusedWaivers, ["GHSA-aaaa-bbbb-cccc/left-pad"]); // red if `used` is never filled
});

test("real tree: the committed waiver file is well-formed and holds no active waiver without an owner and reason", () => {
  const doc = loadJson(fileURLToPath(new URL("./vulnerability-waivers.json", import.meta.url)));
  // Uses the real clock on purpose: a waiver that has expired makes this test (and the hosted check) fail until a human removes or renews it.
  assert.deepEqual(validateWaivers(doc, Date.now()), []);
});
