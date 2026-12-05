// Find-usages view model (CIB-31, ux-spec 3.3 and 3.4; MOCK/UNIT ONLY: nothing imports this file and nothing produces its input yet).
// Pure: no DOM, no timers, no messaging. The input types below are LOCAL copies of the client result shape on purpose (the client is
// not merged); rows hold positions and paths only, never source text (DATA-RETENTION).
//
// Honesty rule (ADR-0012 section 5a): ONLY state `none` may say "No usages found in this snapshot". `partial` says results may be
// incomplete; `unknown`, `unindexed`, `unavailable`, `stale`, `needs-reload` and `unsupported-language` never claim emptiness. A reply
// that says `usages` but carries no rows, a `none` that carries rows or a total, a malformed total or page, a status this file does not
// know (including prototype keys) and a non-object are all shown as `unknown`, never as empty and never as complete.
//
// Paging: a result carries a caller-chosen identity `key` (for example `${sha}:${path}:${line}:${start}`). Pages merge only when the key
// is equal AND the page is the previous page (or a replay of it, de-duplicated by row position). A page above 0 without such a carry
// is shown as `earlier-not-loaded` (its own rows, an honest banner, no "Usages in this snapshot", no more).
//
// KEY CONTRACT (the caller's duty, not checkable here): the key must encode everything that makes two pages of one listing comparable,
// i.e. the snapshot sha, the declaring path and position of the symbol, AND the completeness class the worker answered with (`usages`
// or `partial`). A key reused across snapshots or completeness classes would let unrelated pages merge and read as one complete list.
//
// Bounds and display: a page of more than PAGE rows, an accumulated list above MAX_LISTED rows, a path above MAX_PATH, and any row or
// carry that is not well formed are `unknown` (the size check runs BEFORE any row is read, so a huge array costs nothing).
//
// Displayed paths (heading, group `label`, row `text`, declaration) are built from DISPLAY UNITS, one per code point: a backslash is
// shown as `\\` (so literal text that looks like an escape differs from a real character), and control, bidi, invisible/format and
// space-like characters other than U+0020 (see `isHidden`, which includes lone surrogates and U+FFFD itself, so a literal replacement
// character differs from an escaped lone surrogate) as `\uXXXX` or `\u{XXXXX}`. Space-like characters are escaped too, because
// a no-break space is indistinguishable from a space on screen. A path of at most DISPLAY_PATH units is shown whole; a longer one keeps
// its first 99 units, an ellipsis and its last 100 units, so a cut never splits a surrogate pair or an escape. The ORIGINAL path is
// still held in `GroupView.path`, `RowView.row` and `Carry.rows`; callers must show `label` and `text`, never those fields.
//
// Groups are keyed by the RAW path, so two paths whose display strings are equal stay two groups. For a screen-reader user the second
// and later groups of one list that share a display string get a suffix ` (2)`, ` (3)` (group order) in `label`, `heading` and row
// `text`; a label that is unique in its list is never changed.

export type UsageRow = { path: string; line: number; start: number; end: number };
export type UsagesResult =
  | {
      status: "usages";
      key: string;
      state: "usages" | "partial" | "none" | "unknown";
      total: number;
      page: number;
      rows: UsageRow[];
    }
  | { status: "loading" | "unavailable" | "stale" | "needs-reload" | "unindexed" | "unsupported-language" };

export type ViewState =
  | "loading"
  | "usages"
  | "partial"
  | "none"
  | "unknown"
  | "earlier-not-loaded"
  | "unavailable"
  | "stale"
  | "needs-reload"
  | "unindexed"
  | "unsupported-language";

/** What a listing view hands back so the next page can continue it (`View.carry`). */
export type Carry = { key: string; state: "usages" | "partial"; page: number; rows: readonly UsageRow[] };
/** Context the page knows and the result does not. `carry` is the previous listing view's `carry` (ux-spec 3.3.3). */
export type ViewContext = {
  currentPath?: string;
  declaration?: { path: string; line: number };
  carry?: Carry | null | undefined;
};
/** `text` is both the visible text and the accessible name (WCAG 2.5.3 label in name). */
export type RowView = { row: UsageRow; text: string };
export type GroupView = { path: string; label: string; heading: string; rows: RowView[] };
export type View = {
  state: ViewState;
  /** Changes whenever the announcement must be repeated even if its text is equal: the listing key and page, else the state. */
  id: string;
  banner: string;
  /** Replaces (never appends to) the polite live region. */
  announce: string;
  busy: boolean;
  declaration: string | null;
  groups: GroupView[];
  /** Rows listed in `groups`, in display order. */
  shown: number;
  /** Next page index when "Show more" is offered (exact N only for state `usages`), else null. */
  more: { page: number; label: string } | null;
  /** Non-null only for `usages` and `partial`. */
  carry: Carry | null;
};

/** Page size of ADR-0012 section 11 (a local copy: this file imports nothing). */
export const PAGE = 20;
export const MAX_LISTED = 10_000;
export const MAX_PATH = 4096;
export const DISPLAY_PATH = 200;

const TEXT: Record<Exclude<ViewState, "usages">, [banner: string, announce: string]> = {
  loading: ["Looking up usages", "Looking up usages"],
  partial: ["Partial results. Usages may be incomplete.", "Partial results"],
  none: ["No usages found in this snapshot", "No usages found in this snapshot"],
  unknown: ["Usages could not be determined for this symbol.", "Usages could not be determined"],
  "earlier-not-loaded": [
    "Earlier results are not loaded. Search again from the start.",
    "Earlier results are not loaded",
  ],
  unavailable: ["Navigation isn't available right now.", "Navigation isn't available"],
  stale: ["These results are for another version of this page.", "Results are for another version"],
  "needs-reload": ["This page is out of date. Reload it to navigate.", "Page is out of date, reload to navigate"],
  unindexed: ["This version isn't indexed yet.", "This version isn't indexed"],
  "unsupported-language": ["Usages aren't available for this language.", "Usages aren't available for this language"],
};
const SIMPLE = ["loading", "unavailable", "stale", "needs-reload", "unindexed", "unsupported-language"] as const;
const isSimple = (s: unknown): s is (typeof SIMPLE)[number] => SIMPLE.some((x) => x === s);
const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const isRow = (r: unknown): r is UsageRow => {
  const o = r as Record<string, unknown> | null;
  return (
    typeof o === "object" &&
    o !== null &&
    typeof o.path === "string" &&
    o.path.length <= MAX_PATH &&
    isCount(o.line) &&
    isCount(o.start) &&
    isCount(o.end)
  );
};
const validCarry = (c: unknown): c is Carry => {
  const o = c as Record<string, unknown> | null;
  return (
    typeof o === "object" &&
    o !== null &&
    typeof o.key === "string" &&
    (o.state === "usages" || o.state === "partial") &&
    isCount(o.page) &&
    Array.isArray(o.rows) &&
    o.rows.length <= MAX_LISTED &&
    Array.from(o.rows).every(isRow)
  );
};
const isHidden = (c: number) =>
  c <= 0x1f ||
  (c >= 0x7f && c <= 0xa0) ||
  c === 0xad ||
  c === 0x34f ||
  c === 0x61c ||
  c === 0x115f ||
  c === 0x1160 ||
  c === 0x1680 ||
  (c >= 0x180b && c <= 0x180e) ||
  (c >= 0x2000 && c <= 0x200f) ||
  c === 0x2028 ||
  c === 0x2029 ||
  (c >= 0x202a && c <= 0x202f) ||
  c === 0x205f ||
  (c >= 0x2060 && c <= 0x206f) ||
  c === 0x3000 ||
  c === 0x3164 ||
  (c >= 0xd800 && c <= 0xdfff) ||
  (c >= 0xfe00 && c <= 0xfe0f) ||
  c === 0xfeff ||
  c === 0xffa0 ||
  c === 0xfffd ||
  (c >= 0xe0000 && c <= 0xe007f) ||
  (c >= 0xe0100 && c <= 0xe01ef);

function unitOf(ch: string): string {
  const c = ch.codePointAt(0) ?? 0;
  if (ch === "\\") return "\\\\";
  if (!isHidden(c)) return ch;
  return c > 0xffff ? `\\u{${c.toString(16)}}` : `\\u${c.toString(16).padStart(4, "0")}`;
}

/** Path text for display (see the header): one unit per code point, escapes for hidden characters and backslash, middle ellipsis. */
export function displayPath(path: string): string {
  const units = Array.from(path, unitOf);
  return units.length <= DISPLAY_PATH
    ? units.join("")
    : `${units.slice(0, 99).join("")}\u2026${units.slice(-100).join("")}`;
}

function plain(state: Exclude<ViewState, "usages" | "partial">, extra: Partial<View> = {}): View {
  const [banner, announce] = TEXT[state];
  return {
    state,
    id: state,
    banner,
    announce,
    busy: state === "loading",
    declaration: null,
    groups: [],
    shown: 0,
    more: null,
    carry: null,
    ...extra,
  };
}

// Two groups can share one display string only when both paths were cut (a shorter display is injective), and a suffixed label is
// then longer than any display, so the suffix cannot collide with another label. Group keys stay the raw paths.
function labels(paths: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return paths.map((path) => {
    const s = displayPath(path);
    const n = (seen.get(s) ?? 0) + 1;
    seen.set(s, n);
    return n === 1 ? s : `${s} (${n})`;
  });
}

function group(rows: readonly UsageRow[], currentPath: string | undefined): GroupView[] {
  const byPath = new Map<string, UsageRow[]>();
  for (const r of rows) {
    const g = byPath.get(r.path);
    if (g) g.push(r);
    else byPath.set(r.path, [r]);
  }
  const paths = [...byPath.keys()];
  if (currentPath !== undefined && byPath.has(currentPath))
    paths.unshift(...paths.splice(paths.indexOf(currentPath), 1));
  const names = labels(paths);
  return paths.map((path, i) => {
    const rs = byPath.get(path) ?? [];
    const shown = names[i] ?? displayPath(path);
    return {
      path,
      label: shown,
      heading: `${shown} (${rs.length} shown)`,
      rows: rs.map((row) => ({ row, text: `${shown} line ${row.line}` })),
    };
  });
}

function unique(rows: readonly UsageRow[]): UsageRow[] {
  const seen = new Set<string>();
  const out: UsageRow[] = [];
  for (const r of rows) {
    const k = `${r.path}\0${r.line}\0${r.start}\0${r.end}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

/** Map a client result to display states. The first group is the current file, then files in order of first appearance. */
export function viewOf(result: UsagesResult, ctx: ViewContext = {}): View {
  const r = result as unknown as Record<string, unknown> | null;
  if (typeof r !== "object" || r === null) return plain("unknown");
  if (isSimple(r.status)) return plain(r.status);
  if (r.status !== "usages") return plain("unknown");
  const u = result as Extract<UsagesResult, { status: "usages" }>;
  if (!Array.isArray(u.rows) || typeof u.key !== "string" || !isCount(u.total) || !isCount(u.page))
    return plain("unknown");
  if (u.rows.length > PAGE || !Array.from(u.rows).every(isRow)) return plain("unknown");
  const d = ctx.declaration;
  const declaration =
    d && typeof d.path === "string" && d.path.length <= MAX_PATH && isCount(d.line)
      ? `Declaration: ${displayPath(d.path)}:${d.line}`
      : null;
  if (u.state === "none")
    return u.total === 0 && u.rows.length === 0 && u.page === 0 ? plain("none", { declaration }) : plain("unknown");
  if ((u.state !== "usages" && u.state !== "partial") || u.rows.length === 0) return plain("unknown");

  const c = ctx.carry;
  if (c !== null && c !== undefined && !validCarry(c)) return plain("unknown");
  const link = c && c.key === u.key && c.state === u.state && (u.page === c.page || u.page === c.page + 1) ? c : null;
  const rows = unique(link && u.page > 0 ? [...link.rows, ...u.rows] : u.rows);
  if (rows.length > MAX_LISTED) return plain("unknown");
  if (u.page > 0 && !link)
    return plain("earlier-not-loaded", {
      id: `earlier-not-loaded|${u.key}|${u.page}`,
      groups: group(rows, ctx.currentPath),
      shown: rows.length,
    });

  const remaining = Math.max(0, u.total - rows.length);
  const partial = u.state === "partial";
  const label = partial ? "Show more" : `Show ${Math.min(PAGE, remaining)} more`;
  const more = remaining > 0 ? { page: u.page + 1, label } : null;
  const banner = partial
    ? `${TEXT.partial[0]}${more ? " More results may be available." : ""}`
    : "Usages in this snapshot";
  const announce = partial
    ? `${TEXT.partial[1]}, ${rows.length} shown${more ? ", more results may be available" : ""}`
    : `${rows.length}${more ? ` of ${u.total}` : ""} usages shown${more ? `, ${remaining} more available` : ""}`;
  return {
    state: u.state,
    id: `${u.key}|${u.page}`,
    banner,
    announce,
    busy: false,
    declaration,
    groups: group(rows, ctx.currentPath),
    shown: rows.length,
    more,
    carry: { key: u.key, state: u.state, page: u.page, rows },
  };
}
