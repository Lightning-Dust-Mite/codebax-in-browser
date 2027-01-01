// Same-file jump (CIB-27): bring one rendered line of the displayed file into view. Pure DOM, no navigation: the address bar, the
// history and the page hint are untouched, so the hint stays valid for the jump that follows. GitHub virtualises long files (a row far
// from the viewport is not in the DOM), so `reachLine` first scrolls to where the row should be, the way a user would, and looks again
// on the next few frames; when the row still is not there it says so (false) and the caller keeps what it had.

import { lineNumberOf, mainRegion } from "../githubDom";

type Found =
  | { readonly kind: "one"; readonly el: Element }
  | { readonly kind: "none" }
  | { readonly kind: "ambiguous" };

function find(root: ParentNode, line: number): Found {
  const region = mainRegion(root);
  if (region === null) return { kind: "none" };
  // Only a row whose own number is this line; two such rows are ambiguous: no jump.
  const rows = Array.from(
    region.querySelectorAll(`.react-file-line[id="LC${line}"], .react-file-line[data-line-number="${line}"]`),
  ).filter((r) => lineNumberOf(r) === line);
  const [first] = rows;
  if (first === undefined) return { kind: "none" };
  return rows.length === 1 ? { kind: "one", el: first } : { kind: "ambiguous" };
}

const validLine = (line: number): boolean => Number.isSafeInteger(line) && line >= 1;

export function scrollToLine(root: ParentNode, line: number): boolean {
  if (!validLine(line)) return false;
  const found = find(root, line);
  if (found.kind !== "one") return false;
  found.el.scrollIntoView({ block: "center" });
  return true;
}

/** Frames `reachLine` waits for GitHub to render after a scroll, in total. */
export const REACH_FRAMES = 4;

export type ReachEnv = { raf(cb: () => void): void; scrollBy(dy: number): void; viewportHeight(): number };

const pageEnv = (): ReachEnv => ({
  raf: (cb) => {
    requestAnimationFrame(() => cb());
  },
  scrollBy: (dy) => window.scrollBy({ top: dy, behavior: "instant" }),
  viewportHeight: () => window.innerHeight,
});

/**
 * Where the row of `line` should sit, in viewport px, from the rendered row whose number is nearest and the measured pitch between
 * the first and last rendered rows (a wrapped row makes this approximate: the next frame re-measures from a nearer row). Null when
 * nothing can be measured.
 */
function estimateTop(root: ParentNode, line: number): number | null {
  const region = mainRegion(root);
  if (region === null) return null;
  const known: { n: number; top: number }[] = [];
  for (const r of Array.from(region.querySelectorAll(".react-file-line"))) {
    const n = lineNumberOf(r);
    if (n !== null) known.push({ n, top: r.getBoundingClientRect().top });
  }
  const lo = known.reduce<(typeof known)[number] | undefined>(
    (a, k) => (a === undefined || k.n < a.n ? k : a),
    undefined,
  );
  const hi = known.reduce<(typeof known)[number] | undefined>(
    (a, k) => (a === undefined || k.n > a.n ? k : a),
    undefined,
  );
  if (lo === undefined || hi === undefined || hi.n === lo.n) return null;
  const pitch = (hi.top - lo.top) / (hi.n - lo.n);
  if (!Number.isFinite(pitch) || pitch <= 0) return null;
  const anchor = known.reduce((a, k) => (Math.abs(k.n - line) < Math.abs(a.n - line) ? k : a), lo);
  return anchor.top + (line - anchor.n) * pitch;
}

/**
 * Scroll to `line`, also when GitHub has not rendered its row: estimate where it is, scroll there, and look again on each of the next
 * `REACH_FRAMES` frames (no timer, no polling beyond that). `done(true)` once the row was scrolled to, `done(false)` when it cannot be
 * reached (not found, ambiguous, or no measurable row); it is called exactly once, synchronously when the row is already rendered,
 * and not at all after the returned `cancel` ran (a route change).
 */
export function reachLine(
  root: Document,
  line: number,
  done: (ok: boolean) => void,
  env: ReachEnv = pageEnv(),
): () => void {
  let frames = 0;
  let cancelled = false;
  const attempt = (): void => {
    if (cancelled) return;
    const found = validLine(line) ? find(root, line) : ({ kind: "none" } as const);
    if (found.kind === "one") {
      found.el.scrollIntoView({ block: "center" });
      done(true);
      return;
    }
    const top = found.kind === "none" && validLine(line) && frames < REACH_FRAMES ? estimateTop(root, line) : null;
    if (top === null) {
      done(false);
      return;
    }
    frames += 1;
    env.scrollBy(top - env.viewportHeight() / 2);
    env.raf(attempt);
  };
  attempt();
  return () => {
    cancelled = true;
  };
}
