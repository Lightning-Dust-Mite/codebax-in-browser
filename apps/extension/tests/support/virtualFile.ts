// A fake of GitHub's virtualised code view for jsdom/happy-dom tests (CIB-27): `total` lines of `rowHeight` px, of which only a window
// around the scroll position is rendered, and only when a frame ticks (GitHub renders after the scroll, not during it). Layout is
// modelled by getBoundingClientRect on each row; nothing here says anything about a real browser.

export type VirtualFile = {
  readonly region: HTMLElement;
  readonly scrolled: number[]; // lines passed to a row's scrollIntoView, in order
  readonly scrollCalls: number[]; // dy of every scrollBy
  /** false: GitHub never renders another window (a stalled or blocked view). */
  renders: boolean;
  scrollY: number;
  renderedLines(): number[];
  /** Renders the window for the current scroll position. Called by `tick` before the queued frame callbacks run. */
  render(): void;
  /** One animation frame: GitHub renders, then the callbacks queued so far run (callbacks queued meanwhile wait for the next tick). */
  tick(): void;
  pendingFrames(): number;
  env: { raf(cb: () => void): void; scrollBy(dy: number): void; viewportHeight(): number };
};

export function virtualFile(
  o: { total?: number; rowHeight?: number; viewport?: number; window?: number; from?: number } = {},
): VirtualFile {
  const total = o.total ?? 1400;
  const h = o.rowHeight ?? 20;
  const vh = o.viewport ?? 600;
  const span = o.window ?? 60;
  const region = document.createElement("div");
  region.className = "react-code-lines";
  document.body.appendChild(region);
  const queue: (() => void)[] = [];
  const f: VirtualFile = {
    region,
    scrolled: [],
    scrollCalls: [],
    renders: true,
    scrollY: 0,
    renderedLines: () => Array.from(region.children).map((c) => Number(c.id.slice(2))),
    render() {
      const first = Math.max(1, Math.floor(f.scrollY / h) - 10);
      const last = Math.min(total, first + span - 1);
      region.replaceChildren(...Array.from({ length: last - first + 1 }, (_, i) => row(first + i)));
    },
    tick() {
      if (f.renders) f.render();
      for (const cb of queue.splice(0)) cb();
    },
    pendingFrames: () => queue.length,
    env: {
      raf: (cb) => {
        queue.push(cb);
      },
      scrollBy: (dy) => {
        f.scrollCalls.push(dy);
        f.scrollY = Math.max(0, f.scrollY + dy);
      },
      viewportHeight: () => vh,
    },
  };
  function row(n: number): HTMLElement {
    const el = document.createElement("div");
    el.id = `LC${n}`;
    el.className = "react-code-text react-file-line html-div";
    el.textContent = `line ${n}`;
    el.getBoundingClientRect = () => ({ top: (n - 1) * h - f.scrollY, height: h }) as DOMRect;
    el.scrollIntoView = () => {
      f.scrolled.push(n);
      f.scrollY = (n - 1) * h - vh / 2;
    };
    return el;
  }
  f.scrollY = Math.max(0, ((o.from ?? 1) - 1) * h - vh / 2);
  f.render();
  return f;
}
