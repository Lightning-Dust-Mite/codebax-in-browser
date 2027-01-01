// GitHub code-view selectors (hand-written approximation of the react blob view; see tests/fixtures/github/README.md).
// Tiny and dependency-free: the bootstrap imports it for the hover-region predicate, the lazy chunk for the token hit test.
// Every selector here is a drift risk; the DOM contract tests fail loudly when one stops matching the fixtures.

export const SEL = {
  /** Hidden textarea the react code view keeps for keyboard selection; its presence says "this is the react code view". */
  cursorArea: "#read-only-cursor-text-area",
  /** Container of all rendered code lines. */
  region: ".react-code-lines",
  /**
   * One rendered line in EITHER shape (CIB-27, observed on live github.com 2026-12-06): the server-rendered/old rows carry
   * `data-line-number` inside a `.react-code-line-contents` wrapper; the hydrated rows (virtualized or not) are
   * `<div id="LC<n>" class="react-code-text react-code-line-contents-no-virtualization react-file-line html-div">` with NO
   * `data-line-number` and no wrapper (the number lives on the separate gutter div). The number comes from `lineNumberOf`.
   */
  row: ".react-code-lines .react-file-line",
} as const;

export const COMMENT_CLASS = "pl-c";
export const LINE_NUMBER_ATTR = "data-line-number";
export const LINE_TEXT_ATTR = "data-code-text";

const POSITIVE_INT = /^[1-9][0-9]{0,8}$/;
const ROW_ID = /^LC([1-9][0-9]{0,8})$/;

/**
 * The 1-based line number of a rendered row, from its own `data-line-number` and/or its `id="LC<n>"`. Fails closed: when both are
 * present and disagree, when neither is present or well formed, or when the row sits inside another row, the answer is null (never a
 * guess, never the gutter's number). A null here makes the caller report an unsupported DOM and do nothing.
 */
export function lineNumberOf(row: Element): number | null {
  const attr = row.getAttribute(LINE_NUMBER_ATTR);
  const fromAttr = attr === null ? null : POSITIVE_INT.test(attr) ? Number(attr) : NaN;
  const idMatch = ROW_ID.exec(row.getAttribute("id") ?? "");
  const fromId = idMatch === null ? null : Number(idMatch[1]);
  if (Number.isNaN(fromAttr)) return null;
  if (fromAttr !== null && fromId !== null && fromAttr !== fromId) return null;
  if (row.parentElement?.closest(SEL.row) != null) return null;
  return fromAttr ?? fromId;
}

/**
 * THE code region of the displayed file: the one and only `.react-code-lines` that holds a numbered row. A second such region (a side
 * panel, a reference snippet of ANOTHER file) makes the page ambiguous, so the answer is null and every caller treats the page as
 * having no usable code view: a line number must never be resolved against a region that may show a different file.
 *
 * A region with no numbered row is not a file view: while the viewport is inside a function GitHub adds a sticky header whose own
 * `.react-code-lines` holds a copy of the enclosing `def` line with no `LC<n>` id and no line number (observed 2026-12-07). Counting it
 * made every such page "ambiguous", so Back could not reach line 16 from line 626.
 */
export function mainRegion(root: ParentNode): Element | null {
  const all = Array.from(root.querySelectorAll(SEL.region)).filter((r) =>
    Array.from(r.querySelectorAll(SEL.row)).some((row) => lineNumberOf(row) !== null),
  );
  return all.length === 1 ? (all[0] ?? null) : null;
}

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
