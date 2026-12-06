// Token hit test over the GitHub code view. Layout is NOT computed here: the caller supplies a caret position (a text node and an
// offset, from `caretPositionFromPoint` in a real browser), so this stays testable without layout. Anything that does not match
// the expected structure is a typed `unsupported-dom` result: no throw, no guess.

import { COMMENT_CLASS, LINE_TEXT_ATTR, lineNumberOf, mainRegion, SEL } from "../githubDom";

export type UnsupportedReason =
  | "no-code-view" // page has no react code view markers at all
  | "no-line" // inside the code lines but not inside a recognizable line
  | "bad-line-number"
  | "text-mismatch" // `data-code-text` disagrees with the rendered text: the structure no longer means what we think
  | "comment"; // token inside a comment: not a lookup target

export type TokenHit =
  | { kind: "token"; line: number; start: number; end: number; text: string }
  | { kind: "no-token" }
  | { kind: "unsupported-dom"; reason: UnsupportedReason };

export type Caret = { readonly node: Node; readonly offset: number };

/** Layout-dependent part, kept behind an interface: real Chromium only (happy-dom has no layout). */
export interface CaretResolver {
  caretAt(x: number, y: number): Caret | null;
}

const IDENT_UNIT = /[\p{L}\p{N}_$]/u;
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

const unsupported = (reason: UnsupportedReason): TokenHit => ({ kind: "unsupported-dom", reason });

function elementOf(node: Node): Element | null {
  return node.nodeType === ELEMENT_NODE ? (node as Element) : node.parentElement;
}

/** UTF-16 column of the caret within `line`, or null when the caret is not inside it. */
function columnOf(line: Element, caret: Caret): number | null {
  let col = 0;
  let found: number | null = null;
  const walk = (n: Node): void => {
    if (found !== null) return;
    if (n === caret.node) {
      if (n.nodeType === TEXT_NODE) {
        found = col + Math.min(caret.offset, (n.textContent ?? "").length);
      } else {
        const kids = Array.from(n.childNodes).slice(0, caret.offset);
        found = col + kids.reduce((sum, k) => sum + (k.textContent ?? "").length, 0);
      }
      return;
    }
    if (n.nodeType === TEXT_NODE) col += (n.textContent ?? "").length;
    else for (const child of Array.from(n.childNodes)) walk(child);
  };
  walk(line);
  return found;
}

function inComment(from: Element, line: Element): boolean {
  for (let e: Element | null = from; e !== null && e !== line; e = e.parentElement)
    if (e.classList.contains(COMMENT_CLASS)) return true;
  return false;
}

export function hitTestCaret(root: ParentNode, caret: Caret): TokenHit {
  const region = mainRegion(root); // null when there is none OR more than one: ambiguous, fail closed
  if (root.querySelector(SEL.cursorArea) === null || region === null) return unsupported("no-code-view");
  const el = elementOf(caret.node);
  if (el === null) return { kind: "no-token" };
  if (!region.contains(el)) return { kind: "no-token" }; // outside the code lines: ordinary page
  const line = el.closest(SEL.row);
  if (line === null) return unsupported("no-line");
  // Hydrated rows carry no data-code-text to cross-check, so refuse a row whose text may differ from what is displayed.
  if (line.querySelector('[hidden], [aria-hidden="true"]') !== null) return unsupported("text-mismatch");
  const lineNo = lineNumberOf(line);
  if (lineNo === null) return unsupported("bad-line-number");
  const text = line.textContent ?? "";
  const declared = line.getAttribute(LINE_TEXT_ATTR);
  if (declared !== null && declared !== text) return unsupported("text-mismatch");
  const col = columnOf(line, caret);
  if (col === null) return unsupported("no-line");
  if (inComment(el, line)) return unsupported("comment");

  let at = col;
  if (!IDENT_UNIT.test(text.charAt(at))) at -= 1; // caret at the end of a word
  if (at < 0 || !IDENT_UNIT.test(text.charAt(at))) return { kind: "no-token" };
  let start = at;
  let end = at + 1;
  while (start > 0 && IDENT_UNIT.test(text.charAt(start - 1))) start -= 1;
  while (end < text.length && IDENT_UNIT.test(text.charAt(end))) end += 1;
  const word = text.slice(start, end);
  if (/^\p{N}/u.test(word)) return { kind: "no-token" }; // numeric literal
  return { kind: "token", line: lineNo, start, end, text: word };
}

export function hitTestPoint(root: ParentNode, resolver: CaretResolver, x: number, y: number): TokenHit {
  let caret: Caret | null;
  try {
    caret = resolver.caretAt(x, y);
  } catch {
    return { kind: "no-token" };
  }
  return caret === null ? { kind: "no-token" } : hitTestCaret(root, caret);
}
