// Pure reader logic (no DOM, no engine): stale-result protection, token segmentation, usages ordering, back-navigation state.

/** A result computed for one revision may only be shown under that same revision: anything else is refused, visibly. */
export function acceptResult(displayedRevision, result) {
  if (typeof displayedRevision !== "string" || displayedRevision === "") {
    return { ok: false, message: "Refused: no revision is pinned for this view." };
  }
  if (result === null || typeof result !== "object" || result.revision !== displayedRevision) {
    const got = typeof result?.revision === "string" ? result.revision.slice(0, 12) : "none";
    return {
      ok: false,
      message: `Refused: result is for revision ${got}, this view shows ${displayedRevision.slice(0, 12)}.`,
    };
  }
  return { ok: true };
}

export const EXPERIMENTAL_NOTICE =
  "Experimental (Python): answers come from the real indexer but can be incomplete. A missing definition or usage does not mean there is none.";

export const EXPERIMENTAL_SHORT = "Experimental (Python): may be incomplete";

/** Shown on an answered token when the index says some occurrences were bound to ONE of several declarations. Per-token flags are not in the shard, so the note is per data set. */
export const MULTI_DECL_NOTE = "May be one of several declarations.";

export function multiDeclNote(data) {
  const n = data?.coverage?.index?.occurrences?.multiDeclaration;
  return Number.isSafeInteger(n) && n > 0 ? MULTI_DECL_NOTE : null;
}

/** The data set the URL asks for (`?set=<id>`); the first (default) set when absent or unknown, so the bare URL never changes. */
export function pickSet(search, sets) {
  const id = new URLSearchParams(search).get("set");
  return sets.find((s) => s.id === id) ?? sets[0];
}

/** Where the selector sends the page: the default set keeps the bare URL. */
export function setHref(pathname, set, sets) {
  return set.id === sets[0].id ? pathname : `${pathname}?set=${encodeURIComponent(set.id)}`;
}

/** An experimental (Python) data set is never presented as complete: its count is a lower bound and says so. */
export function usagesLabel(count, { known, partial, experimental }) {
  if (!known) return "Usages (unknown)";
  if (partial) return `Usages (${count}+)`;
  return experimental ? `Usages (${count}, may be incomplete)` : `Usages (${count})`;
}

/**
 * Split one source line into plain and token segments. `occs` is a flat list [start, end, start, end, ...] (UTF-16, end exclusive,
 * sorted and non-overlapping, as in a CBXS shard); `occIndexes` maps each pair to its occurrence index in the shard.
 */
export function segmentLine(text, occs) {
  const out = [];
  let at = 0;
  for (let i = 0; i < occs.length; i += 2) {
    const start = occs[i];
    const end = Math.min(occs[i + 1], text.length);
    if (start < at || start >= end) continue;
    if (start > at) out.push({ text: text.slice(at, start) });
    out.push({ text: text.slice(start, end), start, end });
    at = end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/**
 * Two independent layers over one line: the tappable symbol occurrences (`occs`, as for segmentLine) and the syntax classes
 * (`spans`: sorted, non-overlapping { start, end, cls } from tokenize.lineSpans). Returns display nodes in order:
 * `{ pieces }` for plain text and `{ symStart, pieces }` for a symbol; `pieces` are { text, cls } runs (cls "plain" when no class
 * applies). The text of all pieces joined is exactly `text`; a symbol keeps its own columns (`symStart`, `symEnd`: the recorded occurrence) whatever the classes do.
 */
export function layerLine(text, occs, spans) {
  let k = 0;
  const pieces = (from, to) => {
    const out = [];
    let pos = from;
    while (pos < to) {
      while (k < spans.length && spans[k].end <= pos) k++;
      const s = spans[k];
      const inside = s !== undefined && s.start <= pos;
      const end = Math.min(to, inside ? s.end : (s?.start ?? to));
      out.push({ text: text.slice(pos, end), cls: inside ? s.cls : "plain" });
      pos = end;
    }
    return out;
  };
  let at = 0;
  return segmentLine(text, occs).map((seg) => {
    const from = at;
    at += seg.text.length;
    return seg.start === undefined
      ? { pieces: pieces(from, at) }
      : { symStart: seg.start, symEnd: seg.end, pieces: pieces(from, at) };
  });
}

/** The token segment covering column `col`, or null. */
export function symbolAt(segments, col) {
  return segments.find((s) => s.start !== undefined && col >= s.start && col < s.end) ?? null;
}

/** Deterministic usages order: the current file first, then path, line, column. Rows are CBXR rows [pathIdx, line, start, end]. */
export function orderUsages(rows, paths, currentFile) {
  const list = [];
  for (let i = 0; i < rows.length; i += 4) {
    list.push({ path: paths[rows[i]], line: rows[i + 1], start: rows[i + 2], end: rows[i + 3] });
  }
  const rank = (u) => (u.path === currentFile ? 0 : 1);
  list.sort(
    (a, b) =>
      rank(a) - rank(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.line - b.line || a.start - b.start,
  );
  return list.filter(
    (u, i) => i === 0 || u.path !== list[i - 1].path || u.line !== list[i - 1].line || u.start !== list[i - 1].start,
  );
}

/** Back stack of where the reader was: file, scroll offset and the tapped token, so Back returns to the original location. */
export class NavStack {
  #items = [];
  push(state) {
    this.#items.push({ ...state });
  }
  pop() {
    return this.#items.pop() ?? null;
  }
  get depth() {
    return this.#items.length;
  }
}
