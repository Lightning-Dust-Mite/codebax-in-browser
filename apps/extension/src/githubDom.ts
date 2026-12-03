// GitHub code-view selectors (hand-written approximation of the react blob view; see tests/fixtures/github/README.md).
// Tiny and dependency-free: the bootstrap imports it for the hover-region predicate, the lazy chunk for the token hit test.
// Every selector here is a drift risk; the DOM contract tests fail loudly when one stops matching the fixtures.

export const SEL = {
  /** Hidden textarea the react code view keeps for keyboard selection; its presence says "this is the react code view". */
  cursorArea: "#read-only-cursor-text-area",
  /** Container of all rendered code lines. */
  region: ".react-code-lines",
  /** Wrapper of one line's content. */
  lineContents: ".react-code-line-contents",
  /** One rendered line; carries the 1-based `data-line-number`. */
  line: ".react-code-line-contents .react-file-line[data-line-number]",
} as const;

export const COMMENT_CLASS = "pl-c";
export const LINE_NUMBER_ATTR = "data-line-number";
export const LINE_TEXT_ATTR = "data-code-text";

type MaybeElement = { closest?: unknown };

/**
 * Is the event target inside the rendered code lines, or the hidden cursor textarea that may sit above them and receive the
 * pointer in the real page (NOT_VERIFIED in a browser, V4)? Used by the bootstrap's hover intent; layout independent.
 */
export function isCodeRegionTarget(target: unknown): boolean {
  if (typeof target !== "object" || target === null) return false;
  const closest = (target as MaybeElement).closest;
  if (typeof closest !== "function") return false;
  return (closest as (s: string) => unknown).call(target, `${SEL.region}, ${SEL.cursorArea}`) !== null;
}
