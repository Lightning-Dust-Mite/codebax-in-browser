// Same-file jump (CIB-27): bring one rendered line of the displayed file into view. Pure DOM, no navigation: the address bar, the
// history and the page hint are untouched, so the hint stays valid for the jump that follows. A line GitHub has not rendered (it
// virtualises long files) is not scrolled to: the result says so and the caller does nothing more.

import { SEL } from "../githubDom";

export function scrollToLine(root: ParentNode, line: number): boolean {
  if (!Number.isSafeInteger(line) || line < 1) return false;
  const el = root.querySelector(`${SEL.line}[data-line-number="${line}"]`);
  if (el === null) return false;
  el.scrollIntoView({ block: "center" });
  return true;
}
