// Same-file jump (CIB-27): bring one rendered line of the displayed file into view. Pure DOM, no navigation: the address bar, the
// history and the page hint are untouched, so the hint stays valid for the jump that follows. A line GitHub has not rendered (it
// virtualises long files) is not scrolled to: the result says so and the caller does nothing more.

import { lineNumberOf, mainRegion } from "../githubDom";

export function scrollToLine(root: ParentNode, line: number): boolean {
  if (!Number.isSafeInteger(line) || line < 1) return false;
  // Only the one main code region, and only a row whose own number is this line; two such rows are ambiguous: no jump.
  const region = mainRegion(root);
  if (region === null) return false;
  const rows = Array.from(
    region.querySelectorAll(`.react-file-line[id="LC${line}"], .react-file-line[data-line-number="${line}"]`),
  ).filter((r) => lineNumberOf(r) === line);
  const el = rows.length === 1 ? rows[0] : undefined;
  if (el === undefined) return false;
  el.scrollIntoView({ block: "center" });
  return true;
}
