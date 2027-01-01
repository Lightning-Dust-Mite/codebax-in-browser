// The reader's build stamp: which commit of THIS repository the page was built from. Same convention as the extension's options page
// (apps/extension/src/gates/buildRevision.ts): 12 lower-case hex digits, or a 40-digit lower-case git sha shortened to its first 12;
// nothing else is accepted or normalised. build.mjs writes the stamp into index.html; the page renders it with textContent only.
//
// Honesty rules: a value that is not a valid revision is never shown as one (the page says `unknown`); a build from a checkout with
// modified tracked files says `+dirty`; the env override asserts a revision for a build without a usable checkout and carries no
// dirty marker (the override cannot know).

export const BUILD_REVISION_ENV = "CBX_BUILD_REVISION";
export const UNKNOWN_STAMP = "unknown";

const HEX12 = /^[0-9a-f]{12}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const STAMP = /^([0-9a-f]{12})(\+dirty)?$/;

/** 12-hex revision for a 12-hex or 40-hex input, else null. */
export function shortRevision(raw) {
  if (typeof raw !== "string") return null;
  if (HEX12.test(raw)) return raw;
  if (HEX40.test(raw)) return raw.slice(0, 12);
  return null;
}

/** The string stored in index.html: `<12hex>` or `<12hex>+dirty`. Throws on an invalid revision. */
export function encodeStamp(revision, dirty) {
  const short = shortRevision(revision);
  if (short === null)
    throw new Error("build revision must be 12 lower-case hex digits or a 40-digit lower-case git sha");
  return dirty ? `${short}+dirty` : short;
}

/** { revision, dirty } for a well-formed stamp, else null (missing, placeholder, malformed). */
export function decodeStamp(content) {
  const m = typeof content === "string" ? STAMP.exec(content) : null;
  return m === null ? null : { revision: m[1], dirty: m[2] !== undefined };
}

/**
 * The stamp for a build. `git(args)` returns the stdout of `git <args>` run in the checkout. An override in `env` wins and must be
 * valid (throws otherwise, so the build fails). Without an override, a failing git or an unparseable HEAD gives the unknown stamp.
 */
export function resolveStamp({ env, git }) {
  const override = env[BUILD_REVISION_ENV];
  if (override !== undefined && override !== "") {
    const short = shortRevision(override);
    if (short === null) {
      throw new Error(
        `${BUILD_REVISION_ENV} is invalid: must be 12 lower-case hex digits or a 40-digit lower-case git sha`,
      );
    }
    return short;
  }
  try {
    const short = shortRevision(git(["rev-parse", "HEAD"]).trim());
    if (short === null) return UNKNOWN_STAMP;
    return encodeStamp(short, git(["status", "--porcelain", "--untracked-files=no"]).trim() !== "");
  } catch {
    return UNKNOWN_STAMP;
  }
}

/** The one footer line: `Reader build <12hex>[ +dirty] · <set> <12hex> · ...`. A bad stamp or set revision reads `unknown`. */
export function footerText(stampContent, sets) {
  const stamp = decodeStamp(stampContent);
  const head =
    stamp === null ? "Reader build unknown" : `Reader build ${stamp.revision}${stamp.dirty ? " +dirty" : ""}`;
  return [head, ...sets.map((s) => `${s.id} ${shortRevision(s.revision) ?? "unknown"}`)].join(" · ");
}
