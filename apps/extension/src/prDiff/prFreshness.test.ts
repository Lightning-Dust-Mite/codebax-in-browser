import { describe, expect, it } from "vitest";
import { callsSpent, confirmFresh, type PrIdentity } from "./prFreshness";

// Synthetic fixtures for the revised ADR-0023 section 8 (freshness; PROPOSED design, nothing wired, no endpoint called).
// LOCAL_EQUIVALENT_PASS only: they prove the pure decision, not GitHub behaviour and not CIB-51.
const B1 = "a".repeat(40); // base tip before
const B2 = "d".repeat(40); // base tip after a same-ref advance
const M = "e".repeat(40); // merge base
const M2 = "f".repeat(40);
const H = "b".repeat(40); // current head
const OLD_H = "c".repeat(40); // head before a force push (still resolves as a commit)

const identity = (over: PrIdentity = {}): PrIdentity => ({
  state: "open",
  headSha: H,
  headRepo: "o/r",
  baseRepo: "o/r",
  baseRef: "main",
  baseSha: B1,
  ...over,
});
const compare = (over = {}) => ({
  requestedBaseSha: B1,
  requestedHeadSha: H,
  echoedHeadSha: H,
  mergeBaseSha: M,
  ...over,
});
const rows = { headSha: H, mergeBaseSha: M };
const run = (o: Partial<Parameters<typeof confirmFresh>[0]> = {}) =>
  confirmFresh({ hint: rows, first: identity(), compare: compare(), closing: identity(), ...o });

describe("confirmFresh: the bracket binds the rows to the current PR identity", () => {
  it("accepts one complete, identical bracket whose merge base matches the rendered rows", () => {
    expect(run()).toEqual({ ok: true, pair: { mergeBaseSha: M, headSha: H } });
  });
  it("force push: the old head still resolves as a commit but the fresh PR head differs, so the rows are stale", () => {
    expect(run({ hint: { headSha: OLD_H, mergeBaseSha: M } })).toEqual({ ok: false, reason: "stale" });
  });
  it("same-head retarget: a fresh merge base that differs from the rendered rows' merge base is stale", () => {
    expect(run({ compare: compare({ mergeBaseSha: M2 }) })).toEqual({ ok: false, reason: "stale" });
  });
  it("same-ref tip advance B1 to B2 with the head fixed: the closing read differs, rows matching the old merge base are not used", () => {
    const r = run({ closing: identity({ baseSha: B2 }) });
    expect(r).toEqual({ ok: false, reason: "stale" });
  });
  it.each([
    ["state", { state: "closed" }, "not-open"],
    ["headSha", { headSha: OLD_H }, "stale"],
    ["headRepo", { headRepo: "x/r" }, "fork"],
    ["baseRepo", { baseRepo: "x/r" }, "fork"],
    ["baseRef", { baseRef: "release" }, "stale"],
    ["baseSha", { baseSha: B2 }, "stale"],
  ])("the closing read differs in %s: both sides refuse", (_f, over, reason) => {
    expect(run({ closing: identity(over) })).toEqual({ ok: false, reason });
  });
  it("a differing field in the OPENING read is equally refused (tip advanced before the closing read)", () => {
    expect(run({ first: identity({ baseSha: B2 }) })).toEqual({ ok: false, reason: "stale" });
  });
});

describe("confirmFresh: uncertainty refuses the whole pair", () => {
  it("a missing closing read (denied or failed) is never a pass", () => {
    expect(run({ closing: undefined })).toEqual({ ok: false, reason: "unconfirmed" });
    expect(run({ first: undefined })).toEqual({ ok: false, reason: "unconfirmed" });
    expect(run({ compare: undefined })).toEqual({ ok: false, reason: "unconfirmed" });
  });
  it.each([
    ["merged or closed PR", { state: "merged" }, "not-open"],
    ["fork head", { headRepo: "fork/r" }, "fork"],
    ["abbreviated head", { headSha: "bbbbbbb" }, "bad-identity"],
    ["upper-case tip", { baseSha: B1.toUpperCase() }, "bad-identity"],
    ["empty ref", { baseRef: "" }, "bad-identity"],
    ["missing repo", { baseRepo: undefined }, "bad-identity"],
    ["numeric state", { state: 1 }, "bad-identity"],
  ])("refuses %s on both reads", (_n, over, reason) => {
    expect(run({ first: identity(over), closing: identity(over) })).toEqual({ ok: false, reason });
  });
  it("a compare keyed on a branch name or on other SHAs is not the immutable B1...H pair", () => {
    expect(run({ compare: compare({ requestedBaseSha: "main" }) })).toEqual({ ok: false, reason: "compare-unkeyed" });
    expect(run({ compare: compare({ requestedBaseSha: undefined }) })).toEqual({
      ok: false,
      reason: "compare-unkeyed",
    });
    expect(run({ compare: compare({ requestedBaseSha: B2 }) })).toEqual({ ok: false, reason: "stale" });
    expect(run({ compare: compare({ requestedHeadSha: OLD_H }) })).toEqual({ ok: false, reason: "stale" });
  });
  it("a malformed or missing merge base from the compare, or a missing row hint, never passes", () => {
    expect(run({ compare: compare({ mergeBaseSha: "xyz" }) })).toEqual({ ok: false, reason: "bad-sha" });
    expect(run({ compare: compare({ mergeBaseSha: undefined }) })).toEqual({ ok: false, reason: "missing-base" });
    expect(run({ hint: { headSha: H } })).toEqual({ ok: false, reason: "base-unbound" });
    expect(run({ hint: {} })).toMatchObject({ ok: false });
  });
  it("a degenerate pair (merge base equal to head) is refused", () => {
    expect(run({ compare: compare({ mergeBaseSha: H }), hint: { headSha: H, mergeBaseSha: H } })).toEqual({
      ok: false,
      reason: "degenerate-pair",
    });
  });
  it("mutation check: every single-field perturbation of the closing read is refused", () => {
    for (const f of ["state", "headSha", "headRepo", "baseRepo", "baseRef", "baseSha"] as const) {
      const other = f === "headSha" || f === "baseSha" ? "9".repeat(40) : "other";
      expect(run({ closing: identity({ [f]: other }) }), f).toMatchObject({ ok: false });
    }
  });
});

describe("confirmFresh: identity shape and endpoints (review of #811)", () => {
  const same = (over: PrIdentity) => ({ first: identity(over), closing: identity(over) });
  it.each([
    ["repo without owner", { headRepo: "not-a-full-name", baseRepo: "not-a-full-name" }],
    ["repo with an empty owner", { headRepo: "/r", baseRepo: "/r" }],
    ["repo with an empty name", { headRepo: "o/", baseRepo: "o/" }],
    ["repo with three parts", { headRepo: "o/r/x", baseRepo: "o/r/x" }],
    ["repo with a space", { headRepo: "o/r r", baseRepo: "o/r r" }],
    ["owner starting with a dash", { headRepo: "-o/r", baseRepo: "-o/r" }],
    ["owner over 39 characters", { headRepo: `${"a".repeat(40)}/r`, baseRepo: `${"a".repeat(40)}/r` }],
    ["repo name over 100 characters", { headRepo: `o/${"r".repeat(101)}`, baseRepo: `o/${"r".repeat(101)}` }],
    ["repo name that is a single dot", { headRepo: "o/.", baseRepo: "o/." }],
    ["repo name that is two dots", { headRepo: "o/..", baseRepo: "o/.." }],
    ["blank ref", { baseRef: " " }],
    ["ref with a leading space", { baseRef: " main" }],
    ["ref with a trailing space", { baseRef: "main " }],
    ["ref with an inner space", { baseRef: "ma in" }],
    ["ref with a control character", { baseRef: "ma\u0007in" }],
    ["ref with a double dot", { baseRef: "a..b" }],
    ["ref with a colon", { baseRef: "a:b" }],
    ["ref with a caret, tilde, question mark, star or bracket", { baseRef: "a^b" }],
    ["ref with a backslash", { baseRef: "a\\b" }],
    ["ref with @{", { baseRef: "a@{b" }],
    ["ref that is a single @", { baseRef: "@" }],
    ["ref with a leading slash", { baseRef: "/main" }],
    ["ref with a trailing slash", { baseRef: "main/" }],
    ["ref with an empty component", { baseRef: "a//b" }],
    ["ref ending in a dot", { baseRef: "main." }],
    ["ref component starting with a dot", { baseRef: "a/.b" }],
    ["ref component ending in .lock", { baseRef: "a/b.lock" }],
  ])("refuses malformed identical reads: %s", (_n, over) => {
    expect(run(same(over))).toEqual({ ok: false, reason: "bad-identity" });
  });
  it.each([
    ["owner/repo", { headRepo: "o/r", baseRepo: "o/r" }],
    ["dots, dashes and underscores in the repo name", { headRepo: "my-org/my_repo.js", baseRepo: "my-org/my_repo.js" }],
    ["a one-character owner and repo", { headRepo: "a/b", baseRepo: "a/b" }],
    ["the .github repository", { headRepo: "o/.github", baseRepo: "o/.github" }],
    ["a repo name with a leading and a trailing dot", { headRepo: "o/.x.", baseRepo: "o/.x." }],
    ["a repo name of three dots", { headRepo: "o/...", baseRepo: "o/..." }],
    ["a slash ref", { baseRef: "release/1.2" }],
    ["a deep slash ref", { baseRef: "feature/team/x-1" }],
    ["a ref with a dot, dash and underscore", { baseRef: "v1.2_rc-1" }],
    ["a ref that merely contains the word lock", { baseRef: "lockfile-fix" }],
  ])("valid control still passes without normalisation: %s", (_n, over) => {
    expect(run(same(over))).toEqual({ ok: true, pair: { mergeBaseSha: M, headSha: H } });
  });
  it("repository names are compared exactly, never case-folded", () => {
    expect(run({ first: identity({ headRepo: "O/r" }), closing: identity({ headRepo: "O/r" }) })).toEqual({
      ok: false,
      reason: "fork",
    });
  });
  it("refuses identical endpoints: a base tip equal to the head has no merge base other than itself", () => {
    const r = run({
      first: identity({ baseSha: H }),
      closing: identity({ baseSha: H }),
      compare: compare({ requestedBaseSha: H }),
    });
    expect(r).toEqual({ ok: false, reason: "degenerate-pair" });
  });
  it("valid control for the endpoints: a tip that differs from the head is accepted", () => {
    expect(
      run({
        first: identity({ baseSha: B2 }),
        closing: identity({ baseSha: B2 }),
        compare: compare({ requestedBaseSha: B2 }),
      }),
    ).toEqual({
      ok: true,
      pair: { mergeBaseSha: M, headSha: H },
    });
  });
});

describe("confirmFresh: the compare response must prove its own head (ADR-0023 sections 3.3 and 6.2)", () => {
  // The head SHA is read from the compare RESPONSE: the echo of the requested head where it carries one, otherwise the last commits[]
  // element. The request SHAs are inputs, never proof: a response that proves nothing is refused even when the request was keyed right.
  const noProof = { echoedHeadSha: undefined, lastCommitSha: undefined };
  const PROOF_FIELDS = ["echoedHeadSha", "lastCommitSha"] as const;
  const OK = { ok: true, pair: { mergeBaseSha: M, headSha: H } };

  it("control: the echoed head equals the confirmed head", () => {
    expect(run({ compare: compare({ echoedHeadSha: H }) })).toEqual(OK);
  });
  it("control: with no echo, the last commits[] element equals the confirmed head", () => {
    expect(run({ compare: compare({ ...noProof, lastCommitSha: H }) })).toEqual(OK);
  });
  it("a response that carries no head proof is stale, even though the request was keyed on the right head (the request SHA is never the proof)", () => {
    const c = compare(noProof);
    expect(c.requestedHeadSha).toBe(H);
    expect(run({ compare: c })).toEqual({ ok: false, reason: "stale" });
    expect(run({ compare: compare({ ...noProof, lastCommitSha: H }) })).toEqual(OK);
  });
  it("an empty or truncated commit list with no echo has no valid head proof: stale", () => {
    expect(run({ compare: compare(noProof) })).toEqual({ ok: false, reason: "stale" }); // empty commits[]: no last element
    expect(run({ compare: compare({ ...noProof, lastCommitSha: OLD_H }) })).toEqual({ ok: false, reason: "stale" }); // cut before the head
  });
  it.each(PROOF_FIELDS)(
    "a valid %s that is not the confirmed head is stale (the head moved or the list is cut)",
    (f) => {
      const base = f === "echoedHeadSha" ? {} : noProof;
      expect(run({ compare: compare({ ...base, [f]: OLD_H }) })).toEqual({ ok: false, reason: "stale" });
      expect(run({ compare: compare({ ...base, [f]: B1 }) })).toEqual({ ok: false, reason: "stale" });
      expect(run({ compare: compare({ ...base, [f]: M }) })).toEqual({ ok: false, reason: "stale" });
    },
  );
  const BAD: [string, unknown][] = [
    ["abbreviated", H.slice(0, 7)],
    ["upper-case", H.toUpperCase()],
    ["empty string", ""],
    ["non-hex", "g".repeat(40)],
    ["padded with a space", ` ${H}`],
    ["number", 7],
    ["null", null],
    ["array holding the head", [H]],
    ["object whose toString returns the head", { toString: () => H }],
  ];
  it.each(BAD)("a malformed echo (%s) is refused", (_n, v) => {
    expect(run({ compare: compare({ echoedHeadSha: v }) })).toEqual({ ok: false, reason: "bad-sha" });
  });
  it.each(BAD)("a malformed last commits[] element with no echo (%s) is refused", (_n, v) => {
    expect(run({ compare: compare({ ...noProof, lastCommitSha: v }) })).toEqual({ ok: false, reason: "bad-sha" });
  });
  it("a malformed echo is refused, not replaced by a valid last element", () => {
    expect(run({ compare: compare({ echoedHeadSha: "xyz", lastCommitSha: H }) })).toEqual({
      ok: false,
      reason: "bad-sha",
    });
  });
  it("the echo is the proof where present: a mismatching echo is stale even when the last element matches", () => {
    expect(run({ compare: compare({ echoedHeadSha: OLD_H, lastCommitSha: H }) })).toEqual({
      ok: false,
      reason: "stale",
    });
  });
  it("the echo is the proof where present: the last element is not consulted when the echo matches", () => {
    expect(run({ compare: compare({ echoedHeadSha: H, lastCommitSha: OLD_H }) })).toEqual(OK);
  });
  it("mutation check: flipping any one hex digit of the response head is refused", () => {
    for (let i = 0; i < 40; i++) {
      const flipped = `${H.slice(0, i)}${H[i] === "b" ? "a" : "b"}${H.slice(i + 1)}`;
      expect(run({ compare: compare({ echoedHeadSha: flipped }) }), `echo digit ${i}`).toEqual({
        ok: false,
        reason: "stale",
      });
      expect(run({ compare: compare({ ...noProof, lastCommitSha: flipped }) }), `last digit ${i}`).toEqual({
        ok: false,
        reason: "stale",
      });
    }
  });
  it("the request keying is still checked first: an unkeyed compare with no proof is compare-unkeyed", () => {
    expect(run({ compare: compare({ ...noProof, requestedBaseSha: "main" }) })).toEqual({
      ok: false,
      reason: "compare-unkeyed",
    });
    expect(run({ compare: compare({ ...noProof, requestedBaseSha: B2 }) })).toEqual({ ok: false, reason: "stale" });
  });
  it("the response head is checked before the merge base: a bad merge base with a missing proof is still stale", () => {
    expect(run({ compare: compare({ ...noProof, mergeBaseSha: "xyz" }) })).toEqual({ ok: false, reason: "stale" });
    expect(run({ compare: compare({ mergeBaseSha: "xyz" }) })).toEqual({ ok: false, reason: "bad-sha" });
  });
  it("a proof never rescues a refusal that does not depend on it", () => {
    expect(run({ closing: undefined })).toEqual({ ok: false, reason: "unconfirmed" });
    expect(run({ closing: identity({ baseSha: B2 }) })).toEqual({ ok: false, reason: "stale" });
  });
});

describe("callsSpent: per-call charging of one resolution (ADR-0023 section 6.1)", () => {
  const full = { headConfirmations: 4, openingRead: true, compare: true, closingReadMade: true };
  it("a cold resolution costs up to 7; a further navigation costs 3", () => {
    expect(callsSpent(full)).toBe(7);
    expect(callsSpent({ ...full, headConfirmations: 0 })).toBe(3);
  });
  it("the closing read denied by the budget: 6 spent; made but its response unusable: 7 spent", () => {
    expect(callsSpent({ ...full, closingReadMade: false })).toBe(6);
    expect(callsSpent(full)).toBe(7);
  });
  it("a cold view plus 16 further navigations is exactly the 55 per hour cap; the 17th would exceed it", () => {
    expect(callsSpent(full) + 16 * callsSpent({ ...full, headConfirmations: 0 })).toBe(55);
    expect(callsSpent(full) + 17 * 3).toBeGreaterThan(55);
  });
  it("head confirmations are clamped to 0..4 and a non-integer is charged as the worst case", () => {
    expect(callsSpent({ ...full, headConfirmations: 99 })).toBe(7);
    expect(callsSpent({ ...full, headConfirmations: -3 })).toBe(3);
    expect(callsSpent({ ...full, headConfirmations: Number.NaN })).toBe(7);
  });
});
