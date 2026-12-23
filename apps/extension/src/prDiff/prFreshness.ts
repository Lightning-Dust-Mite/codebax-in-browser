// Pure freshness decision for a PR files view (ADR-0023 section 3.3.1, PROPOSED; findings F4 and F5). No DOM, no network, no wiring, no
// activation: it only decides what to do with answers the caller obtained from fresh, un-cached reads. It cannot tell whether a value
// really came from a fresh read (a CIB-51 wiring obligation, NOT_VERIFIED); it refuses every shape that cannot be consistent.
// Both sides always refuse together: the only success is one complete, mutually consistent pair.

import { SHA40 } from "../route";
import { confirmPair, type PageHint, type PairRefusal, type PairResult } from "./prView";

/** The six fields read from one fresh `pulls/<n>` response. `baseSha` is the base-branch TIP (B1), never the merge base. */
export type PrIdentity = {
  state?: unknown;
  headSha?: unknown;
  headRepo?: unknown;
  baseRepo?: unknown;
  baseRef?: unknown;
  baseSha?: unknown;
};

/**
 * The compare call that was made and its answer: keyed on immutable SHAs, never on a branch name. `requestedBaseSha` and `requestedHeadSha`
 * are what the request asked for; they are never proof of what the response is about. The response proves its own head through one named
 * source (ADR-0023 sections 3.3 and 6.2): `echoedHeadSha`, the echo of the requested head where the response carries one, otherwise
 * `lastCommitSha`, the SHA of the last `commits[]` element (used only when there is no echo).
 */
export type CompareAnswer = {
  requestedBaseSha?: unknown;
  requestedHeadSha?: unknown;
  mergeBaseSha?: unknown;
  echoedHeadSha?: unknown;
  lastCommitSha?: unknown;
};

export type FreshnessRefusal = PairRefusal | "bad-identity" | "not-open" | "fork" | "compare-unkeyed";

export type FreshnessResult = PairResult | { ok: false; reason: FreshnessRefusal };

const IDENTITY_FIELDS = ["state", "headSha", "headRepo", "baseRepo", "baseRef", "baseSha"] as const;

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/; // as in prView.ts parsePrFilesUrl
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/** `owner/repo`, exactly two parts, each in the shape GitHub allows (the repo components `.` and `..` are path segments, not names); compared later by exact equality, never normalised. */
const isFullName = (v: unknown): v is string => {
  if (typeof v !== "string") return false;
  const parts = v.split("/");
  const [owner, repo] = parts;
  return (
    parts.length === 2 &&
    owner !== undefined &&
    repo !== undefined &&
    owner.length <= 39 &&
    OWNER.test(owner) &&
    REPO.test(repo) &&
    repo !== "." &&
    repo !== ".."
  );
};

/**
 * A branch name by the `git check-ref-format` rules, slashes allowed: no control character, space or `~ ^ : ? * [ \\`, no `..` or `@{`, not
 * `@`, no leading, trailing or doubled slash, no component that starts with `.` or ends with `.lock`, and no trailing dot. Never trimmed.
 */
const isRefName = (v: unknown): v is string => {
  if (typeof v !== "string" || v.length === 0 || v === "@") return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what a ref name must not contain
  if (/[\u0000-\u0020\u007f~^:?*[\\]/.test(v) || v.includes("..") || v.includes("@{") || v.endsWith(".")) return false;
  return v.split("/").every((c) => c.length > 0 && !c.startsWith(".") && !c.endsWith(".lock"));
};
const refuse = (reason: FreshnessRefusal): FreshnessResult => ({ ok: false, reason });

function validIdentity(i: PrIdentity | undefined): i is Required<Record<(typeof IDENTITY_FIELDS)[number], string>> {
  return (
    typeof i === "object" &&
    i !== null &&
    typeof i.headSha === "string" &&
    SHA40.test(i.headSha) &&
    typeof i.baseSha === "string" &&
    SHA40.test(i.baseSha) &&
    typeof i.state === "string" &&
    i.state.length > 0 &&
    isFullName(i.headRepo) &&
    isFullName(i.baseRepo) &&
    isRefName(i.baseRef)
  );
}

/**
 * `first`: the fresh PR read before the compare. `compare`: the immutable B1...H compare and its merge base. `closing`: the fresh PR read
 * after the compare; undefined when it was denied or failed. `hint`: what the page shows for the rendered rows (untrusted).
 */
export function confirmFresh(args: {
  hint: PageHint;
  first: PrIdentity | undefined;
  compare: CompareAnswer | undefined;
  closing: PrIdentity | undefined;
}): FreshnessResult {
  const { hint, first, compare, closing } = args;
  if (first === undefined || first === null || compare === undefined || compare === null) return refuse("unconfirmed");
  if (closing === undefined || closing === null) return refuse("unconfirmed"); // the bracket is incomplete: nothing is navigable
  if (!validIdentity(first) || !validIdentity(closing)) return refuse("bad-identity");
  if (first.state !== "open" || closing.state !== "open") return refuse("not-open");
  if (first.headRepo !== first.baseRepo || closing.headRepo !== closing.baseRepo) return refuse("fork");
  // Identical endpoints: `H...H` has no merge base other than H itself, so a tip equal to the head is no PR base (checked on both reads).
  if (first.baseSha === first.headSha || closing.baseSha === closing.headSha) return refuse("degenerate-pair");
  for (const f of IDENTITY_FIELDS) if (first[f] !== closing[f]) return refuse("stale");
  // The compare must have been made on exactly the tip and head of the first read (immutable SHAs, not a branch name).
  if (typeof compare.requestedBaseSha !== "string" || typeof compare.requestedHeadSha !== "string")
    return refuse("compare-unkeyed");
  if (!SHA40.test(compare.requestedBaseSha) || !SHA40.test(compare.requestedHeadSha)) return refuse("compare-unkeyed");
  if (compare.requestedBaseSha !== first.baseSha || compare.requestedHeadSha !== first.headSha) return refuse("stale");
  // The response must prove its own head: the echo where it carries one (even a malformed one is not replaced by the last element), else
  // the last commits[] element. Nothing from the request stands in for it. No proof, or a different head, is stale; a malformed value is a
  // bad SHA. A cut or empty commit list has no valid last element and so no proof.
  const proof = compare.echoedHeadSha !== undefined ? compare.echoedHeadSha : compare.lastCommitSha;
  if (proof === undefined) return refuse("stale");
  if (typeof proof !== "string" || !SHA40.test(proof)) return refuse("bad-sha");
  if (proof !== first.headSha) return refuse("stale");
  // From here the freshly confirmed pair is judged exactly like any confirmation: the rendered rows' hints must equal it.
  return confirmPair(hint, { headSha: first.headSha, mergeBaseSha: compare.mergeBaseSha });
}

/**
 * Calls charged to the api.github.com budget by one resolution (ADR-0023 section 6.1): the head confirmations actually made (0 to 4), the
 * opening PR read, the compare, and the closing PR read when it was MADE (charged even if its response failed). A denied call is not charged.
 */
export function callsSpent(steps: {
  headConfirmations: number;
  openingRead: boolean;
  compare: boolean;
  closingReadMade: boolean;
}): number {
  const h = Number.isInteger(steps.headConfirmations) ? Math.min(Math.max(steps.headConfirmations, 0), 4) : 4;
  return h + (steps.openingRead ? 1 : 0) + (steps.compare ? 1 : 0) + (steps.closingReadMade ? 1 : 0);
}
