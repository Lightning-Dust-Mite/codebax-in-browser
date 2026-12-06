// Same-file jump (CIB-27): bring one rendered line of the displayed file into view. Pure DOM, no navigation: the address bar, the
// history and the page hint are untouched, so the hint stays valid for the jump that follows. A line GitHub has not rendered (it
// virtualises long files) is not scrolled to: the result says so and the caller does nothing more.

import { lineNumberOf, SEL } from "../githubDom";

export function scrollToLine(root: ParentNode, line: number): boolean {
  if (!Number.isSafeInteger(line) || line < 1) return false;
  // A row is found by its own number (never the gutter's): id="LC<n>" for the hydrated rows, data-line-number for the older shape.
  const el = Array.from(
    root.querySelectorAll(`${SEL.row}[id="LC${line}"], ${SEL.row}[data-line-number="${line}"]`),
  ).find((r) => lineNumberOf(r) === line);
  if (el === undefined) return false;
  el.scrollIntoView({ block: "center" });
  return true;
}
