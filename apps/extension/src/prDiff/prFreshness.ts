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

/** The compare call that was made and its answer: keyed on immutable SHAs, never on a branch name. */
export type CompareAnswer = { requestedBaseSha?: unknown; requestedHeadSha?: unknown; mergeBaseSha?: unknown };

export type FreshnessRefusal = PairRefusal | "bad-identity" | "not-open" | "fork" | "compare-unkeyed";

export type FreshnessResult = PairResult | { ok: false; reason: FreshnessRefusal };

const IDENTITY_FIELDS = ["state", "headSha", "headRepo", "baseRepo", "baseRef", "baseSha"] as const;

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const refuse = (reason: FreshnessRefusal): FreshnessResult => ({ ok: false, reason });

function validIdentity(i: PrIdentity | undefined): i is Required<Record<(typeof IDENTITY_FIELDS)[number], string>> {
  return (
    typeof i === "object" &&
    i !== null &&
    typeof i.headSha === "string" &&
    SHA40.test(i.headSha) &&
    typeof i.baseSha === "string" &&
    SHA40.test(i.baseSha) &&
    nonEmpty(i.state) &&
    nonEmpty(i.headRepo) &&
    nonEmpty(i.baseRepo) &&
    nonEmpty(i.baseRef)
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
  for (const f of IDENTITY_FIELDS) if (first[f] !== closing[f]) return refuse("stale");
  // The compare must have been made on exactly the tip and head of the first read (immutable SHAs, not a branch name).
  if (typeof compare.requestedBaseSha !== "string" || typeof compare.requestedHeadSha !== "string")
    return refuse("compare-unkeyed");
  if (!SHA40.test(compare.requestedBaseSha) || !SHA40.test(compare.requestedHeadSha)) return refuse("compare-unkeyed");
  if (compare.requestedBaseSha !== first.baseSha || compare.requestedHeadSha !== first.headSha) return refuse("stale");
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
