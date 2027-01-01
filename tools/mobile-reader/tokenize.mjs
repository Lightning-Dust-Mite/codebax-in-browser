// Small local syntax tokenizer for the reader (TypeScript and Python). No dependency, no network: the reader colours source text
// itself. It is a lexical highlighter, not a parser: every token is a [start, end) UTF-16 range of the ORIGINAL text, the tokens
// are contiguous and cover the whole text, so joining their slices always reproduces the source exactly.
//
// Token types: kw, lit (true/None/...), str, com (comment), num, typ (Capitalised name), fn (name followed by "("), deco (Python
// decorator), plain (everything else, including whitespace and punctuation). Unterminated strings end at the line end (comments
// and triple-quoted strings at the end of the text), so a stray quote can never swallow the rest of a file.

const TS_KEYWORDS = new Set(
  (
    "abstract as async await break case catch class const continue debugger declare default delete do else enum export " +
    "extends finally for function if implements import in instanceof interface keyof let namespace new private protected " +
    "public readonly return satisfies static super switch this throw try typeof var void while with yield"
  ).split(" "),
);
const TS_LITERALS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity"]);
const TS_PRIMITIVES = new Set(["string", "number", "boolean", "bigint", "symbol", "object", "unknown", "never", "any"]);
const TS_REGEX_AFTER = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);
const PY_KEYWORDS = new Set(
  (
    "and as assert async await break class continue def del elif else except finally for from global if import in is " +
    "lambda nonlocal not or pass raise return try while with yield"
  ).split(" "),
);
const PY_LITERALS = new Set(["True", "False", "None"]);

const WS = /\s+/y;
const TS_IDENT = /[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*/uy;
const PY_IDENT = /[\p{ID_Start}_]\p{ID_Continue}*/uy;
const TS_NUMBER =
  /0[xX][\da-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?n?/y;
const PY_NUMBER =
  /0[xX][\da-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?[jJ]?/y;
const PY_STRING_OPEN = /(?:[rR][bBfF]?|[bB][rR]?|[fF][rR]?|[uU])?('''|"""|'|")/y;
const PY_DECORATOR = /@[ \t]*[\p{ID_Start}_][\p{ID_Continue}.]*/uy;
const CALL = /[ \t]*\(/y;

const at = (re, src, i) => {
  re.lastIndex = i;
  return re.exec(src);
};

/** A name that looks like a type or class: `Handler`, `T`, not the constant `MAX_SIZE`. */
const looksLikeType = (w) => /^[A-Z]/.test(w) && !/^[A-Z][A-Z0-9_]+$/.test(w);

/** End of a quoted run that starts after its opening delimiter at `from`. `delim` longer than one char means triple-quoted. */
function scanQuoted(src, from, delim) {
  const n = src.length;
  const triple = delim.length === 3;
  let j = from;
  while (j < n) {
    const c = src[j];
    if (c === "\\") {
      j += src[j + 1] === "\r" && src[j + 2] === "\n" ? 3 : 2;
    } else if (src.startsWith(delim, j)) {
      return j + delim.length;
    } else if (c === "\n" && !triple) {
      return j;
    } else j++;
  }
  return n;
}

function finish(tokens, n) {
  // Merge neighbours of the same type so plain runs are single tokens; positions stay exact.
  const out = [];
  for (const t of tokens) {
    const last = out[out.length - 1];
    if (last !== undefined && last.type === t.type && last.end === t.start) last.end = t.end;
    else out.push({ ...t });
  }
  if (out.length === 0 && n > 0) out.push({ type: "plain", start: 0, end: n });
  return out;
}

function tokenizeTypescript(src) {
  const n = src.length;
  const tokens = [];
  const braces = []; // one open-brace counter per active `${ ... }` template expression
  let prev = null; // last significant token: { kind: "kw" | "id" | "punct" | "lit", text }
  let i = 0;
  const emit = (type, start, end, sig) => {
    tokens.push({ type, start, end });
    if (sig !== undefined) prev = sig;
  };
  // A template chunk: from `from` (a backtick or the `}` closing an expression) to the next `${`, closing backtick or the end.
  const template = (from) => {
    let j = from + 1;
    while (j < n) {
      if (src[j] === "\\") j += 2;
      else if (src[j] === "`") {
        emit("str", from, j + 1, { kind: "lit", text: "`" });
        return j + 1;
      } else if (src[j] === "$" && src[j + 1] === "{") {
        braces.push(0);
        emit("str", from, j + 2, { kind: "punct", text: "{" });
        return j + 2;
      } else j++;
    }
    emit("str", from, n, { kind: "lit", text: "`" });
    return n;
  };
  const regexEnd = (from) => {
    let inClass = false;
    // Bounded: an unclosed class would otherwise rescan to the end of the line at every `/`.
    const limit = Math.min(n, from + 1 + MAX_REGEX_LENGTH);
    for (let j = from + 1; j < limit; j++) {
      const c = src[j];
      if (c === "\n") return -1;
      if (c === "\\") j++;
      else if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) {
        let k = j + 1;
        while (k < n && /[a-z]/.test(src[k])) k++;
        return k;
      }
    }
    return -1;
  };
  while (i < n) {
    const c = src[i];
    const ws = at(WS, src, i);
    if (ws !== null) {
      emit("plain", i, i + ws[0].length);
      i += ws[0].length;
    } else if (c === "/" && src[i + 1] === "/") {
      let j = src.indexOf("\n", i);
      if (j < 0) j = n;
      emit("com", i, j);
      i = j;
    } else if (c === "/" && src[i + 1] === "*") {
      const j = src.indexOf("*/", i + 2);
      const end = j < 0 ? n : j + 2;
      emit("com", i, end);
      i = end;
    } else if (c === '"' || c === "'") {
      const end = scanQuoted(src, i + 1, c);
      emit("str", i, end, { kind: "lit", text: c });
      i = end;
    } else if (c === "`") {
      i = template(i);
    } else if (c === "{") {
      if (braces.length > 0) braces[braces.length - 1]++;
      emit("plain", i, i + 1, { kind: "punct", text: c });
      i++;
    } else if (c === "}") {
      if (braces.length > 0 && braces[braces.length - 1] === 0) {
        braces.pop();
        i = template(i);
      } else {
        if (braces.length > 0) braces[braces.length - 1]--;
        emit("plain", i, i + 1, { kind: "punct", text: c });
        i++;
      }
    } else if (/[\d]/.test(c) || (c === "." && /\d/.test(src[i + 1] ?? ""))) {
      const m = at(TS_NUMBER, src, i);
      const len = m === null ? 1 : m[0].length;
      emit("num", i, i + len, { kind: "lit", text: "0" });
      i += len;
    } else if (c === "/" && regexAllowed(prev)) {
      const end = regexEnd(i);
      if (end < 0) {
        emit("plain", i, i + 1, { kind: "punct", text: c });
        i++;
      } else {
        emit("str", i, end, { kind: "lit", text: "/" });
        i = end;
      }
    } else {
      const m = at(TS_IDENT, src, i);
      if (m === null) {
        emit("plain", i, i + 1, { kind: "punct", text: c });
        i++;
        continue;
      }
      const w = m[0];
      const end = i + w.length;
      let type = "plain";
      let kind = "id";
      if (
        TS_KEYWORDS.has(w) ||
        (w === "type" && typeDeclaration(prev, src, end)) ||
        (w === "from" && quoteAhead(src, end))
      ) {
        type = "kw";
        kind = "kw";
      } else if (TS_LITERALS.has(w)) type = "lit";
      else if (TS_PRIMITIVES.has(w) || looksLikeType(w)) type = "typ";
      else if (at(CALL, src, end) !== null) type = "fn";
      emit(type, i, end, { kind, text: w });
      i = end;
    }
  }
  return finish(tokens, n);
}

/** A `/` starts a regex literal only where an operand is expected; otherwise it is division and stays plain. */
function regexAllowed(prev) {
  if (prev === null) return true;
  if (prev.kind === "punct") return !")]}".includes(prev.text);
  return prev.kind === "kw" && TS_REGEX_AFTER.has(prev.text);
}

/** `type` is a keyword in `type Name =` (statement start or after export/declare/import), not as a parameter named `type`. */
function typeDeclaration(prev, src, end) {
  const starts = prev === null || (prev.kind === "punct" && (prev.text === ";" || prev.text === "}"));
  const modifier = prev?.kind === "kw" && ["export", "declare", "import"].includes(prev.text);
  return (starts || modifier) && /[ \t]+[\p{ID_Start}$_{*]/uy.test(src.slice(end, end + 6));
}

function quoteAhead(src, end) {
  return /[ \t]*['"]/y.test(src.slice(end, end + 8));
}

function tokenizePython(src) {
  const n = src.length;
  const tokens = [];
  let i = 0;
  const emit = (type, start, end) => tokens.push({ type, start, end });
  const lineStartOnlyBlank = (pos) => {
    let j = pos - 1;
    while (j >= 0 && (src[j] === " " || src[j] === "\t")) j--;
    return j < 0 || src[j] === "\n" || src[j] === "\r";
  };
  while (i < n) {
    const c = src[i];
    const ws = at(WS, src, i);
    if (ws !== null) {
      emit("plain", i, i + ws[0].length);
      i += ws[0].length;
    } else if (c === "#") {
      let j = src.indexOf("\n", i);
      if (j < 0) j = n;
      emit("com", i, j);
      i = j;
    } else if (/\d/.test(c) || (c === "." && /\d/.test(src[i + 1] ?? ""))) {
      const m = at(PY_NUMBER, src, i);
      const len = m === null ? 1 : m[0].length;
      emit("num", i, i + len);
      i += len;
    } else if (c === "@" && lineStartOnlyBlank(i)) {
      const m = at(PY_DECORATOR, src, i);
      const len = m === null ? 1 : m[0].length;
      emit(m === null ? "plain" : "deco", i, i + len);
      i += len;
    } else {
      const open = at(PY_STRING_OPEN, src, i);
      if (open !== null) {
        const end = scanQuoted(src, i + open[0].length, open[1]);
        emit("str", i, end);
        i = end;
        continue;
      }
      const m = at(PY_IDENT, src, i);
      if (m === null) {
        emit("plain", i, i + 1);
        i++;
        continue;
      }
      const w = m[0];
      const end = i + w.length;
      let type = "plain";
      if (PY_KEYWORDS.has(w)) type = "kw";
      else if (PY_LITERALS.has(w)) type = "lit";
      else if (looksLikeType(w)) type = "typ";
      else if (at(CALL, src, end) !== null) type = "fn";
      emit(type, i, end);
      i = end;
    }
  }
  return finish(tokens, n);
}

/** Contiguous tokens covering `text`. `language` is "python" or (anything else) "typescript". */
/** A regex literal longer than this is treated as plain text (keeps a hostile line linear). */
const MAX_REGEX_LENGTH = 1000;

export function tokenize(language, text) {
  return language === "python" ? tokenizePython(text) : tokenizeTypescript(text);
}

/**
 * Per-line class spans for `text.split("\n")`: `result[i]` is a sorted list of { start, end, cls } in LINE-LOCAL UTF-16 columns,
 * covering only non-plain tokens. A token that crosses a newline (block comment, triple-quoted string) is cut at each line end.
 */
export function lineSpans(text, tokens) {
  const starts = [0];
  for (let p = text.indexOf("\n"); p >= 0; p = text.indexOf("\n", p + 1)) starts.push(p + 1);
  const lines = starts.map(() => []);
  let l = 0;
  for (const t of tokens) {
    if (t.type === "plain") continue;
    while (l + 1 < starts.length && starts[l + 1] <= t.start) l++;
    for (let m = l; m < starts.length; m++) {
      const lineEnd = m + 1 < starts.length ? starts[m + 1] - 1 : text.length; // exclusive of the "\n"
      const from = Math.max(t.start, starts[m]);
      const to = Math.min(t.end, lineEnd);
      if (to > from) lines[m].push({ start: from - starts[m], end: to - starts[m], cls: t.type });
      if (t.end <= lineEnd + 1) break;
    }
  }
  return lines;
}
