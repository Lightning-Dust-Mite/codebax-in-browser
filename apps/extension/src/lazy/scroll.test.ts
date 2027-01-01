// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadFixture } from "../../tests/github-fixtures";
import { type VirtualFile, virtualFile } from "../../tests/support/virtualFile";
import { REACH_FRAMES, reachLine, scrollToLine } from "./scroll";

// MOCK/UNIT ONLY (happy-dom): says nothing about real scrolling in GitHub's virtualised view.

afterEach(() => document.body.replaceChildren());

function page() {
  const d = loadFixture("blob-python.html");
  const calls: [string, unknown][] = [];
  for (const el of Array.from(d.querySelectorAll("[data-line-number]")))
    el.scrollIntoView = vi.fn((arg) => {
      calls.push([el.getAttribute("data-line-number") ?? "", arg]);
    });
  return { d, calls };
}

describe("scrollToLine", () => {
  it("scrolls exactly the rendered line to the centre and reports it", () => {
    const { d, calls } = page();
    expect(scrollToLine(d, 2)).toBe(true);
    expect(calls).toEqual([["2", { block: "center" }]]);
  });

  it("does nothing for a line that is not rendered or not a positive safe integer", () => {
    const { d, calls } = page();
    for (const line of [9999, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])
      expect(scrollToLine(d, line)).toBe(false);
    expect(calls).toEqual([]);
  });

  it("never builds a selector from anything but a validated integer", () => {
    const { d } = page();
    expect(scrollToLine(d, '2"] , body[x="' as unknown as number)).toBe(false);
  });

  it("changes neither the address nor the history", () => {
    const { d } = page();
    const before = [location.href, history.length];
    scrollToLine(d, 2);
    expect([location.href, history.length]).toEqual(before);
  });
});

describe("with GitHub's sticky scope header present (live 2027-01-02)", () => {
  // Scrolled inside a function, GitHub adds a second `.react-code-lines` (one unnumbered row: the enclosing `def`). The jump Back to
  // line 16 was refused because two regions made the page "ambiguous".
  function withSticky() {
    const { d, calls } = page();
    const sticky = d.createElement("div");
    sticky.id = "repos-sticky-header";
    sticky.innerHTML =
      '<div class="react-code-lines"><div class="react-code-text react-file-line">def total(items):</div></div>';
    d.body.prepend(sticky);
    return { d, calls };
  }

  it("scrollToLine still finds the one numbered row", () => {
    const { d, calls } = withSticky();
    expect(scrollToLine(d, 2)).toBe(true);
    expect(calls).toEqual([["2", { block: "center" }]]);
  });

  it("reachLine scrolls to a rendered row at once", () => {
    const { d, calls } = withSticky();
    const done = vi.fn();
    reachLine(d, 2, done, { raf: vi.fn(), scrollBy: vi.fn(), viewportHeight: () => 800 });
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
    expect(calls).toEqual([["2", { block: "center" }]]);
  });
});

describe("reachLine (virtualised long file)", () => {
  // The fake keeps only a window of rows rendered and renders a new window one frame after a scroll (GitHub's behaviour, modelled).
  const run = (file: VirtualFile, line: number) => {
    const done = vi.fn();
    reachLine(document, line, done, file.env);
    return done;
  };

  it("a rendered row is scrolled to at once, with no estimate and no frame", () => {
    const file = virtualFile({ from: 626 });
    const done = run(file, 626);
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
    expect(file.scrolled).toEqual([626]);
    expect(file.scrollCalls).toEqual([]);
    expect(file.pendingFrames()).toBe(0);
  });

  it("a row that is not rendered is brought into view by an estimate, then found on a later frame", () => {
    const file = virtualFile({ from: 626 }); // line 16 is ~12000 px above and not rendered
    expect(file.renderedLines()).not.toContain(16);
    const done = run(file, 16);
    expect(done).not.toHaveBeenCalled(); // not decided synchronously
    expect(file.scrollCalls).toHaveLength(1);
    expect(file.scrollCalls[0] as number).toBeLessThan(0); // upward
    file.tick(); // GitHub renders the window around the new position; the retry finds line 16
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
    expect(file.scrolled).toEqual([16]);
  });

  it("reaches a row far below as well, and re-estimates from the nearer rendered rows when the first estimate falls short", () => {
    const file = virtualFile({ from: 16, window: 40 });
    const done = run(file, 1300);
    for (let i = 0; i < 5 && file.pendingFrames() > 0; i++) file.tick();
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
    expect(file.scrolled).toEqual([1300]);
  });

  it("gives up with false after a bounded number of frames when the row never renders", () => {
    const file = virtualFile({ from: 626 });
    file.renders = false;
    const done = run(file, 16);
    let frames = 0;
    while (file.pendingFrames() > 0) {
      file.tick();
      frames += 1;
      expect(frames).toBeLessThanOrEqual(REACH_FRAMES);
    }
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    expect(file.scrolled).toEqual([]);
  });

  it("two rows with the same number are ambiguous: false at once, no scroll, no frame", () => {
    const file = virtualFile({ from: 626 });
    const dup = file.region.children[3]?.cloneNode(true) as Element;
    file.region.appendChild(dup);
    const n = Number(dup.id.slice(2));
    const done = run(file, n);
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    expect(file.scrolled).toEqual([]);
    expect(file.scrollCalls).toEqual([]);
    expect(file.pendingFrames()).toBe(0);
  });

  it("no rendered row to measure from, or a second code region: false, nothing scrolled", () => {
    const empty = document.createElement("div");
    empty.className = "react-code-lines";
    document.body.appendChild(empty);
    const d1 = vi.fn();
    const env = { raf: vi.fn(), scrollBy: vi.fn(), viewportHeight: () => 600 };
    reachLine(document, 16, d1, env);
    expect(d1).toHaveBeenCalledExactlyOnceWith(false);
    empty.remove();
    expect(env.scrollBy).not.toHaveBeenCalled();
    expect(env.raf).not.toHaveBeenCalled();
  });

  it("two code regions that BOTH hold numbered rows are ambiguous: false, nothing scrolled", () => {
    const mk = (): Element => {
      const region = document.createElement("div");
      region.className = "react-code-lines";
      const row = document.createElement("div");
      row.className = "react-file-line";
      row.id = "LC16";
      row.setAttribute("data-line-number", "16");
      row.textContent = "x = 1";
      region.appendChild(row);
      document.body.appendChild(region);
      return region;
    };
    const a = mk();
    const b = mk();
    const env = { raf: vi.fn(), scrollBy: vi.fn(), viewportHeight: () => 600 };
    const done = vi.fn();
    reachLine(document, 16, done, env);
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    expect(env.scrollBy).not.toHaveBeenCalled();
    expect(env.raf).not.toHaveBeenCalled();
    a.remove();
    b.remove();
  });

  it("an unnumbered decoy region with code-looking text never wins over the numbered one", () => {
    const file = virtualFile({ from: 626 });
    const decoy = document.createElement("div");
    decoy.className = "react-code-lines";
    const row = document.createElement("div");
    row.className = "react-file-line";
    row.textContent = "datetime_obj = match_to_datetime(datetime_match)";
    decoy.appendChild(row);
    document.body.appendChild(decoy);
    const n = Number(file.region.children[3]?.id.slice(2));
    const done = run(file, n);
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
    expect(file.scrolled.length).toBe(1);
    decoy.remove();
  });

  it("invalid lines are refused without touching the page", () => {
    const file = virtualFile({ from: 626 });
    for (const line of [0, -1, 1.5, Number.NaN, 2 ** 53]) {
      const done = run(file, line);
      expect(done).toHaveBeenCalledExactlyOnceWith(false);
    }
    expect(file.scrollCalls).toEqual([]);
  });

  it("does not navigate: no history or location call", () => {
    const push = vi.spyOn(history, "pushState");
    const replace = vi.spyOn(history, "replaceState");
    const file = virtualFile({ from: 626 });
    run(file, 16);
    file.tick();
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
