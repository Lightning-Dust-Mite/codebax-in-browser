// Linear scanner for `import` keywords in built bundles (ADR-0009). Replaces comment-tolerant regexes, which backtrack exponentially
// or quadratically on hostile input (`import` followed by many `/**/` or `/*`). It works on the RAW text and never deletes or rewrites
// anything: it finds each `import` word, skips the trivia that follows (whitespace, block comments, line comments, HTML-like
// comments), and classifies the next character. It does not tokenize JS, so an `import` inside a string or regex literal is still
// examined (conservative: it can only add reports, never hide a real `import(`).
//
// Cost: O(n + k log n) for n characters and k `import` words. The positions of every block-comment close and every line
// terminator are collected in one pass and searched by bisection, and the end of a trivia chain is memoized, so many `import`
// words inside one long comment do not each walk the same chain again.

export interface ImportSites {
  /** Index of each `import` followed (after trivia) by `(`: a dynamic import call. */
  readonly dynamic: readonly { readonly at: number; readonly paren: number }[];
  /** Index of each `import` at a statement start followed (after trivia) by an identifier, `{`, `*` or a quote: a static import. */
  readonly static: readonly number[];
  /** Index of each `export` at a statement start followed (after trivia) by `{`, `*` or an identifier: an export or re-export statement. */
  readonly exports: readonly number[];
}

// ECMAScript WhiteSpace and LineTerminator code points.
const isLineTerminator = (c: number): boolean => c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029;
const isWhitespace = (c: number): boolean =>
  c === 0x09 ||
  c === 0x0b ||
  c === 0x0c ||
  c === 0x20 ||
  c === 0xa0 ||
  c === 0x1680 ||
  (c >= 0x2000 && c <= 0x200a) ||
  c === 0x202f ||
  c === 0x205f ||
  c === 0x3000 ||
  c === 0xfeff;
// Identifier characters: ASCII word characters and `$`, and any non-ASCII code point that is NOT ECMAScript WhiteSpace or a
// LineTerminator. Conservative on purpose (not the full ID_Start/ID_Continue tables), but it must use the SAME whitespace
// definition as the trivia skipping: treating NBSP, U+FEFF, U+3000, U+2028 and friends as identifier characters would make
// `import` + NBSP + `(u)` or U+2028 + `import(u)` look like a longer word and hide a real import.
const isIdentChar = (c: number): boolean =>
  (c >= 0x30 && c <= 0x39) ||
  (c >= 0x41 && c <= 0x5a) ||
  (c >= 0x61 && c <= 0x7a) ||
  c === 0x5f ||
  c === 0x24 ||
  (c > 0x7f && !isWhitespace(c) && !isLineTerminator(c));

/** Smallest element of the sorted array that is >= `from`, or -1. */
function nextAtOrAfter(sorted: readonly number[], from: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sorted[mid] ?? 0) < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? (sorted[lo] ?? -1) : -1;
}

export function scanImports(src: string): ImportSites {
  const n = src.length;
  const closes: number[] = []; // index of each "*/"
  const terminators: number[] = []; // index of each line terminator
  for (let i = 0; i < n; i++) {
    const c = src.charCodeAt(i);
    if (isLineTerminator(c)) terminators.push(i);
    else if (c === 0x2a && src.charCodeAt(i + 1) === 0x2f) closes.push(i);
  }
  const memo = new Map<number, number>(); // start of a trivia chain -> first position after it

  /** First index at or after `from` that is not whitespace or a comment. */
  const skipTrivia = (from: number): number => {
    const visited: number[] = [];
    let p = from;
    let result = -1;
    for (;;) {
      const known = memo.get(p);
      if (known !== undefined) {
        result = known;
        break;
      }
      visited.push(p);
      while (p < n && (isWhitespace(src.charCodeAt(p)) || isLineTerminator(src.charCodeAt(p)))) p++;
      const c = src.charCodeAt(p);
      const d = src.charCodeAt(p + 1);
      if (c === 0x2f && d === 0x2a) {
        // Block comment; unterminated runs to the end of the text.
        const close = nextAtOrAfter(closes, p + 2);
        p = close < 0 ? n : close + 2;
      } else if (
        (c === 0x2f && d === 0x2f) ||
        (c === 0x3c && src.startsWith("<!--", p)) ||
        (c === 0x2d && src.startsWith("-->", p))
      ) {
        // Line comment, or an HTML-like comment: ends at ANY line terminator (\n, \r, U+2028, U+2029). `-->` is a comment only at
        // a line start; elsewhere the input is a syntax error, so treating it as a comment never hides runnable code.
        const end = nextAtOrAfter(terminators, p);
        p = end < 0 ? n : end;
      } else {
        result = p;
        break;
      }
    }
    // Memoize only chains of more than one trivia token: a single token is as cheap to redo as to look up.
    if (visited.length > 2) for (const v of visited) memo.set(v, result);
    return result;
  };

  /** Is the `import` at `at` at a statement start: nothing before it, or `;` / `}` / a line terminator (through whitespace only)? */
  const atStatementStart = (at: number): boolean => {
    let p = at - 1;
    while (p >= 0 && isWhitespace(src.charCodeAt(p))) p--;
    if (p < 0) return true;
    const c = src.charCodeAt(p);
    return c === 0x3b || c === 0x7d || isLineTerminator(c);
  };

  const dynamic: { at: number; paren: number }[] = [];
  const staticImports: number[] = [];
  const exportStatements: number[] = [];
  /** Visits each standalone occurrence of `word` (not `x.word`, not part of a longer identifier) with the first non-trivia index after it. */
  const eachWord = (word: string, visit: (at: number, next: number) => void): void => {
    let pos = 0;
    for (;;) {
      const at = src.indexOf(word, pos);
      if (at < 0) return;
      pos = at + word.length;
      if (at > 0 && (isIdentChar(src.charCodeAt(at - 1)) || src.charCodeAt(at - 1) === 0x2e)) continue; // `reimport`, `x.import`
      if (isIdentChar(src.charCodeAt(at + word.length))) continue; // `imports`, `importScripts`
      const j = skipTrivia(at + word.length);
      if (j < n) visit(at, j);
    }
  };
  const startsOperand = (c: number): boolean => isIdentChar(c) || c === 0x7b || c === 0x2a;
  eachWord("import", (at, j) => {
    const c = src.charCodeAt(j);
    if (c === 0x28) dynamic.push({ at, paren: j });
    else if (c === 0x2e)
      return; // import.meta
    else if ((startsOperand(c) || c === 0x22 || c === 0x27 || c === 0x60) && atStatementStart(at))
      staticImports.push(at);
  });
  eachWord("export", (at, j) => {
    if (startsOperand(src.charCodeAt(j)) && atStatementStart(at)) exportStatements.push(at);
  });
  return { dynamic, static: staticImports, exports: exportStatements };
}
