// Find-usages view model (CIB-31, ux-spec 3.3 and 3.4; MOCK/UNIT ONLY: nothing imports this file and nothing produces its input yet).
// Pure: no DOM, no timers, no messaging. The input types below are LOCAL copies of the client result shape on purpose (the client is
// not merged); rows hold positions and paths only, never source text (DATA-RETENTION).
//
// Honesty rule (ADR-0012 section 5a): ONLY state `none` may say "No usages found in this snapshot". `partial` says results may be
// incomplete; `unknown`, `unindexed`, `unavailable`, `stale`, `needs-reload` and `unsupported-language` never claim emptiness. A reply
// that says `usages` but carries no rows, or a state this file does not know, is shown as `unknown`, never as empty.

export type UsageRow = { path: string; line: number; start: number; end: number };
export type UsagesResult =
  | {
      status: "usages";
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
  | "unavailable"
  | "stale"
  | "needs-reload"
  | "unindexed"
  | "unsupported-language";

/** Context the page knows and the result does not. `carried` are the rows of earlier pages already shown (ux-spec 3.3.3). */
export type ViewContext = {
  currentPath?: string;
  declaration?: { path: string; line: number };
  carried?: readonly UsageRow[];
};
/** `text` is both the visible text and the accessible name (WCAG 2.5.3 label in name). */
export type RowView = { row: UsageRow; text: string };
export type GroupView = { path: string; heading: string; rows: RowView[] };
export type View = {
  state: ViewState;
  banner: string;
  /** Replaces (never appends to) the polite live region. */
  announce: string;
  busy: boolean;
  declaration: string | null;
  groups: GroupView[];
  /** Rows listed in `groups`, in display order. */
  shown: number;
  /** Next page index when "Show N more" is offered, else null. */
  more: { page: number; label: string } | null;
};

/** Page size of ADR-0012 section 11 (a local copy: this file imports nothing). */
export const PAGE = 20;

const TEXT: Record<Exclude<ViewState, "usages">, [banner: string, announce: string]> = {
  loading: ["Looking up usages", "Looking up usages"],
  partial: ["Partial results. Usages may be incomplete.", "Partial results"],
  none: ["No usages found in this snapshot", "No usages found in this snapshot"],
  unknown: ["Usages could not be determined for this symbol.", "Usages could not be determined"],
  unavailable: ["Navigation isn't available right now.", "Navigation isn't available"],
  stale: ["These results are for another version of this page.", "Results are for another version"],
  "needs-reload": ["This page is out of date. Reload it to navigate.", "Page is out of date, reload to navigate"],
  unindexed: ["This version isn't indexed yet.", "This version isn't indexed"],
  "unsupported-language": ["Usages aren't available for this language.", "Usages aren't available for this language"],
};

const EMPTY: Pick<View, "groups" | "shown" | "more" | "declaration"> = {
  groups: [],
  shown: 0,
  more: null,
  declaration: null,
};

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
  return paths.map((path) => {
    const rs = byPath.get(path) ?? [];
    return {
      path,
      heading: `${path} (${rs.length} shown)`,
      rows: rs.map((row) => ({ row, text: `${path} line ${row.line}` })),
    };
  });
}

/** Map a client result to display states. The first group is the current file, then files in order of first appearance. */
export function viewOf(result: UsagesResult, ctx: ViewContext = {}): View {
  if (result.status !== "usages") {
    const [banner, announce] = TEXT[result.status];
    return { state: result.status, banner, announce, busy: result.status === "loading", ...EMPTY };
  }
  const rows = [...(ctx.carried ?? []), ...result.rows];
  const listed = result.state === "usages" || result.state === "partial";
  const known = result.state === "none" || result.state === "unknown" || listed;
  // Fail closed: rows without a listing state are not shown; a listing state without rows, or an unknown state, is `unknown`.
  const state: ViewState = !known || (listed && rows.length === 0) ? "unknown" : result.state;
  const decl = state === "usages" || state === "partial" || state === "none" ? ctx.declaration : undefined;
  const declaration = decl ? `Declaration: ${decl.path}:${decl.line}` : null;
  if (state !== "usages" && state !== "partial") {
    const [banner, announce] = TEXT[state as Exclude<ViewState, "usages">];
    return { state, banner, announce, busy: false, ...EMPTY, declaration };
  }
  const remaining = Math.max(0, result.total - (result.page * PAGE + result.rows.length));
  const more = remaining > 0 ? { page: result.page + 1, label: `Show ${Math.min(PAGE, remaining)} more` } : null;
  const tail = more ? `, ${remaining} more available` : "";
  const exact = state === "usages" && more ? ` of ${result.total}` : "";
  const banner = state === "usages" ? "Usages in this snapshot" : TEXT.partial[0];
  const announce =
    state === "usages"
      ? `${rows.length}${exact} usages shown${tail}`
      : `${TEXT.partial[1]}, ${rows.length} shown${tail}`;
  return {
    state,
    banner,
    announce,
    busy: false,
    groups: group(rows, ctx.currentPath),
    shown: rows.length,
    more,
    declaration,
  };
}
