// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_LABEL, type IndexViewState, mountIndexProgress } from "./indexProgressView";

function setup(extra: Partial<Parameters<typeof mountIndexProgress>[1]> = {}) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const onStart = vi.fn();
  const onCancel = vi.fn();
  const view = mountIndexProgress(parent, { onStart, onCancel, ...extra });
  const root = (parent.firstElementChild as HTMLElement).shadowRoot as ShadowRoot;
  const q = (sel: string) => root.querySelector(sel) as HTMLElement;
  return {
    parent,
    view,
    onStart,
    onCancel,
    root,
    region: () => q("[role=region]"),
    live: () => q("[role=status]"),
    text: () => q("[role=region] p:nth-of-type(2)"),
    start: () => q("button:nth-of-type(1)") as HTMLButtonElement,
    cancel: () => q("[role=region] button:nth-of-type(2)") as HTMLButtonElement,
    fixture: () => q("[role=region] p"),
  };
}
const S = (s: Partial<IndexViewState> & { status: string }): IndexViewState => s;
afterEach(() => {
  document.body.textContent = "";
});

describe("text per state and phase", () => {
  it.each<[IndexViewState, string]>([
    [S({ status: "idle" }), "This version is not indexed yet."],
    [S({ status: "starting" }), "Starting indexing"],
    [S({ status: "running", phase: "downloading", done: 1_200_000, total: 3_400_000 }), "Downloading 1.2 MB of 3.4 MB"],
    [S({ status: "running", phase: "downloading", done: 1_200_000 }), "Downloading 1.2 MB"],
    [S({ status: "running", phase: "downloading", done: 512 }), "Downloading 512 B"],
    [S({ status: "running", phase: "downloading", done: 12_300 }), "Downloading 12.3 KB"],
    [S({ status: "running", phase: "downloading", done: 2_500_000_000 }), "Downloading 2.5 GB"],
    [S({ status: "running", phase: "downloading" }), "Downloading"],
    [S({ status: "running", phase: "extracting", done: 240 }), "Extracting 240 entries"],
    [S({ status: "running", phase: "indexing", done: 120, total: 800 }), "Indexing 120 of 800 files"],
    [
      S({ status: "running", phase: "indexing", done: 120, total: 800, percent: 15 }),
      "Indexing 120 of 800 files (15%)",
    ],
    [S({ status: "running", phase: "python" }), "Indexing Python files"],
    [S({ status: "running" }), "Indexing"],
    [S({ status: "cancelling" }), "Cancelling indexing"],
    [S({ status: "cancelling", cancelUnconfirmed: true }), "Cancel was not confirmed. Indexing may still be running."],
    [S({ status: "cancelled" }), "Indexing was cancelled."],
    [S({ status: "completed" }), "Indexing complete"],
    [S({ status: "completed", partial: true }), "Partial index: some files were skipped"],
    [S({ status: "failed" }), "Indexing failed."],
    [S({ status: "interrupted" }), "Indexing was interrupted. It can be started again."],
    [S({ status: "busy" }), "Another indexing job is already running."],
    [S({ status: "stale" }), "These results are for another version of this page."],
    [S({ status: "needs-reload" }), "This page is out of date. Reload it to index."],
    [S({ status: "unavailable" }), "Indexing isn't available right now."],
  ])("%j => %s", (state, expected) => {
    const t = setup();
    t.view.render(state);
    expect(t.text().textContent).toBe(expected);
  });

  it("never shows a percent unless the caller provides a valid one", () => {
    const t = setup();
    for (const state of [
      S({ status: "running", phase: "downloading", done: 5 }),
      S({ status: "running", phase: "extracting", done: 5 }),
      S({ status: "running", phase: "indexing", done: 5, total: 10 }),
      S({ status: "running", phase: "indexing", done: 5, total: 10, percent: 101 }),
      S({ status: "running", phase: "indexing", done: 5, total: 10, percent: 50.5 }),
      S({ status: "running", phase: "indexing", done: 5, total: 10, percent: Number.NaN }),
    ]) {
      t.view.render(state);
      expect(t.text().textContent).not.toContain("%");
    }
  });

  it("invalid counts are not shown: done > total, negative, fraction, string", () => {
    const t = setup();
    t.view.render(S({ status: "running", phase: "indexing", done: 9, total: 8 }));
    expect(t.text().textContent).toBe("Indexing 9 files");
    t.view.render(S({ status: "running", phase: "indexing", done: -1, total: 8 }));
    expect(t.text().textContent).toBe("Indexing");
    t.view.render(S({ status: "running", phase: "extracting", done: 1.5 }));
    expect(t.text().textContent).toBe("Extracting");
    t.view.render({ status: "running", phase: "indexing", done: "7", total: 8 } as unknown as IndexViewState);
    expect(t.text().textContent).toBe("Indexing");
  });

  it("an unknown status, prototype key or non-object is shown as unavailable, never as progress", () => {
    const t = setup();
    for (const bad of [S({ status: "toString" }), S({ status: "weird" }), null, "x", 7] as unknown[]) {
      t.view.render(bad as IndexViewState);
      expect(t.text().textContent).toBe("Indexing isn't available right now.");
    }
  });
});

describe("controls and accessibility", () => {
  it("buttons by state: Start only when startable, Cancel only while active (enabled only while running)", () => {
    const t = setup();
    const vis = (b: HTMLButtonElement) => !b.hidden;
    const cases: [string, boolean, boolean, boolean][] = [
      ["idle", true, false, false],
      ["starting", false, true, true],
      ["running", false, true, false],
      ["cancelling", false, true, true],
      ["cancelled", true, false, false],
      ["completed", false, false, false],
      ["failed", true, false, false],
      ["interrupted", true, false, false],
      ["busy", true, false, false],
      ["stale", false, false, false],
      ["needs-reload", false, false, false],
      ["unavailable", true, false, false],
    ];
    for (const [status, start, cancel, cancelDisabled] of cases) {
      t.view.render(S({ status }));
      expect([status, vis(t.start()), vis(t.cancel())]).toEqual([status, start, cancel]);
      if (cancel) expect(t.cancel().disabled).toBe(cancelDisabled);
    }
  });

  it("native buttons call the callbacks on click", () => {
    const t = setup();
    t.view.render(S({ status: "idle" }));
    expect(t.start().tagName).toBe("BUTTON");
    t.start().click();
    expect(t.onStart).toHaveBeenCalledTimes(1);
    t.view.render(S({ status: "running", phase: "python" }));
    t.cancel().click();
    expect(t.onCancel).toHaveBeenCalledTimes(1);
  });

  it("a throwing callback does not break the view", () => {
    const t = setup({
      onStart: () => {
        throw new Error("x");
      },
    });
    t.view.render(S({ status: "idle" }));
    expect(() => t.start().click()).not.toThrow();
    t.view.render(S({ status: "failed" }));
    expect(t.text().textContent).toBe("Indexing failed.");
  });

  it("region is labelled, aria-busy only while starting or running, status node is a sibling of the region", () => {
    const t = setup({ label: "Index this repo" });
    expect(t.region().getAttribute("aria-label")).toBe("Index this repo");
    expect(setup().region().getAttribute("aria-label")).toBe("Code indexing");
    expect(t.live().parentNode).toBe(t.region().parentNode);
    expect(t.region().contains(t.live())).toBe(false);
    expect(t.live().getAttribute("aria-live")).toBe("polite");
    for (const [status, busy] of [
      ["starting", "true"],
      ["running", "true"],
      ["cancelling", "false"],
      ["completed", "false"],
    ] as const) {
      t.view.render(S({ status }));
      expect(t.region().getAttribute("aria-busy")).toBe(busy);
    }
  });

  it("announces on status or phase change only, not for every count", () => {
    const t = setup();
    t.view.render(S({ status: "running", phase: "indexing", done: 1, total: 9 }));
    expect(t.live().textContent).toBe("Indexing 1 of 9 files");
    t.view.render(S({ status: "running", phase: "indexing", done: 2, total: 9 }));
    expect(t.live().textContent).toBe("Indexing 1 of 9 files");
    expect(t.text().textContent).toBe("Indexing 2 of 9 files");
    t.view.render(S({ status: "running", phase: "python" }));
    expect(t.live().textContent).toBe("Indexing Python files");
  });
});

describe("fixture label", () => {
  it("shows PREBUILT FIXTURE PREVIEW only when fixture is true (option or state)", () => {
    expect(setup().fixture().hidden).toBe(true);
    const a = setup({ fixture: true });
    a.view.render(S({ status: "idle" }));
    expect(a.fixture().hidden).toBe(false);
    expect(a.fixture().textContent).toBe(FIXTURE_LABEL);
    const b = setup();
    b.view.render(S({ status: "idle", fixture: true }));
    expect(b.fixture().hidden).toBe(false);
    b.view.render(S({ status: "idle" }));
    expect(b.fixture().hidden).toBe(true);
    const c = setup({ fixture: "yes" as unknown as boolean });
    c.view.render(S({ status: "idle" }));
    expect(c.fixture().hidden).toBe(true);
  });
});

describe("XSS", () => {
  it("hostile label and hostile phase/status strings are inert text or attributes", () => {
    const evil = '<img src=x onerror="globalThis.pwned=1"><script>globalThis.pwned=1</script>';
    const t = setup({ label: evil });
    t.view.render({ status: "running", phase: evil, done: 1 } as IndexViewState);
    t.view.render({ status: evil } as IndexViewState);
    expect(t.region().getAttribute("aria-label")).toBe(evil);
    expect(t.root.querySelector("img,script")).toBeNull();
    expect(t.text().textContent).toBe("Indexing isn't available right now.");
    expect((globalThis as { pwned?: number }).pwned).toBeUndefined();
  });
});

describe("destroy", () => {
  it("removes the host, makes render a no-op and is idempotent", () => {
    const t = setup();
    t.view.render(S({ status: "idle" }));
    const start = t.start();
    t.view.destroy();
    t.view.destroy();
    expect(t.parent.childElementCount).toBe(0);
    t.view.render(S({ status: "failed" }));
    expect(t.text().textContent).toBe("This version is not indexed yet.");
    start.click();
    expect(t.onStart).not.toHaveBeenCalled();
  });

  it("removes exactly the listeners it added", () => {
    const owner = (name: string): object => {
      let proto: object | null = Object.getPrototypeOf(document.createElement("button"));
      while (proto && !Object.hasOwn(proto, name)) proto = Object.getPrototypeOf(proto);
      return proto as object;
    };
    const add = vi.spyOn(owner("addEventListener") as EventTarget, "addEventListener");
    const rem = vi.spyOn(owner("removeEventListener") as EventTarget, "removeEventListener");
    const t = setup();
    const added = add.mock.calls.filter((c) => c[0] === "click");
    expect(added).toHaveLength(2);
    t.view.destroy();
    const removed = rem.mock.calls.filter((c) => c[0] === "click");
    expect(removed.map((c) => c[1])).toEqual(added.map((c) => c[1]));
    add.mockRestore();
    rem.mockRestore();
  });
});
