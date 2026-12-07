// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_LABEL, type IndexViewState, mountIndexProgress, mountIndexView } from "./indexProgressView";

function setup(extra: Partial<Parameters<typeof mountIndexProgress>[1]> = {}) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const onStart = vi.fn();
  const onCancel = vi.fn();
  const onDismiss = vi.fn();
  const view = mountIndexProgress(parent, { onStart, onCancel, onDismiss, fixture: false, ...extra });
  const root = (parent.firstElementChild as HTMLElement).shadowRoot as ShadowRoot;
  const q = (sel: string) => root.querySelector(sel) as HTMLElement;
  return {
    parent,
    view,
    onStart,
    onCancel,
    onDismiss,
    root,
    region: () => q("[role=region]"),
    live: () => q("[role=status]"),
    text: () => q("[role=region] p:nth-of-type(2)"),
    start: () => q("button:nth-of-type(1)") as HTMLButtonElement,
    cancel: () => q("[role=region] button:nth-of-type(2)") as HTMLButtonElement,
    dismiss: () => q("[role=region] button:nth-of-type(3)") as HTMLButtonElement,
    fixture: () => q("[role=region] p"),
  };
}
const S = (s: Partial<IndexViewState> & { status: string }): IndexViewState => ({ fixture: false, ...s });
afterEach(() => {
  document.body.textContent = "";
});

/** A click the browser made for the user: happy-dom cannot make one, so the flag is set on the instance. */
function userClick(el: Element | null | undefined): void {
  const e = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  el?.dispatchEvent(e);
}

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
    [S({ status: "cancelling", cancelUnconfirmed: true }), "Still cancelling. This is taking longer than expected."],
    [S({ status: "cancelled" }), "Indexing was cancelled."],
    [S({ status: "completed" }), "Indexing complete"],
    [S({ status: "completed", partial: true }), "Partial index: definitions are shown only where verified."],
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
      S({ status: "running", phase: "indexing", done: 5, total: 10, percent: -5 }),
      S({ status: "running", phase: "indexing", done: 5, total: 10, percent: 51 }),
      S({ status: "running", phase: "indexing", done: 5, total: 10, percent: 0 }),
      S({ status: "running", phase: "indexing", percent: 50 }),
      S({ status: "running", phase: "indexing", total: 10, percent: 50 }),
      S({ status: "running", phase: "indexing", done: 9, total: 8, percent: 100 }),
      S({ status: "running", phase: "indexing", done: 0, total: 0, percent: 0 }),
      S({ status: "running", phase: "downloading", done: 5, percent: 50 }),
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
      ["starting", false, true, false],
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
    t.view.render(S({ status: "cancelling", cancelUnconfirmed: true }));
    expect([vis(t.cancel()), t.cancel().disabled]).toEqual([true, false]);
    for (const [status, start, cancel, cancelDisabled] of cases) {
      t.view.render(S({ status }));
      expect([status, vis(t.start()), vis(t.cancel())]).toEqual([status, start, cancel]);
      if (cancel) expect(t.cancel().disabled).toBe(cancelDisabled);
    }
  });

  it("a script's click or dispatched click on Start or Cancel calls nothing (isTrusted false)", () => {
    const t = setup();
    t.view.render(S({ status: "idle" }));
    t.start().click();
    t.start().dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    t.view.render(S({ status: "running" }));
    t.cancel().click();
    t.cancel().dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    expect(t.onStart).not.toHaveBeenCalled();
    expect(t.onCancel).not.toHaveBeenCalled();
    userClick(t.cancel());
    expect(t.onCancel).toHaveBeenCalledTimes(1);
  });

  it("native buttons call the callbacks on click", () => {
    const t = setup();
    t.view.render(S({ status: "idle" }));
    expect(t.start().tagName).toBe("BUTTON");
    userClick(t.start());
    expect(t.onStart).toHaveBeenCalledTimes(1);
    t.view.render(S({ status: "running", phase: "python" }));
    userClick(t.cancel());
    expect(t.onCancel).toHaveBeenCalledTimes(1);
  });

  it("a throwing callback does not break the view", () => {
    const t = setup({
      onStart: () => {
        throw new Error("x");
      },
    });
    t.view.render(S({ status: "idle" }));
    expect(() => userClick(t.start())).not.toThrow();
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

describe("fixture label (fail toward showing)", () => {
  const shown = (t: ReturnType<typeof setup>) => !t.fixture().hidden;
  it("is hidden only when the option and the state are both exactly false", () => {
    const t = setup();
    t.view.render(S({ status: "idle" }));
    expect(shown(t)).toBe(false);
  });

  it("is shown when the option or the state is true", () => {
    const a = setup({ fixture: true });
    a.view.render(S({ status: "idle" }));
    expect(shown(a)).toBe(true);
    expect(a.fixture().textContent).toBe(FIXTURE_LABEL);
    const b = setup();
    b.view.render(S({ status: "idle", fixture: true }));
    expect(shown(b)).toBe(true);
    b.view.render(S({ status: "idle", fixture: false }));
    expect(shown(b)).toBe(false);
  });

  it("is shown for any non-boolean value, a missing value, or a state that cannot be read", () => {
    for (const v of ["yes", 1, "false", 0, null, {}]) {
      const t = setup({ fixture: v as unknown as boolean });
      t.view.render(S({ status: "idle" }));
      expect(shown(t)).toBe(true);
      const u = setup();
      u.view.render({ status: "idle", fixture: v } as unknown as IndexViewState);
      expect(shown(u)).toBe(true);
    }
    const missing = setup();
    missing.view.render({ status: "idle" } as unknown as IndexViewState);
    expect(shown(missing)).toBe(true);
    const bad = setup();
    bad.view.render(null as unknown as IndexViewState);
    expect(shown(bad)).toBe(true);
  });

  it("omitting fixture at mount is a type error and shows the label at runtime", () => {
    const parent = document.createElement("div");
    // @ts-expect-error fixture is a required boolean in the mount options
    const view = mountIndexProgress(parent, { onStart: vi.fn(), onCancel: vi.fn() });
    view.render(S({ status: "idle" }));
    const root = (parent.firstElementChild as HTMLElement).shadowRoot as ShadowRoot;
    expect((root.querySelector("[role=region] p") as HTMLElement).hidden).toBe(false);
  });
});

describe("robustness and boundaries", () => {
  it("bytes rounding never prints 1000.0 of a unit", () => {
    const t = setup();
    for (const [n, want] of [
      [999, "999 B"],
      [1000, "1.0 KB"],
      [999_949, "999.9 KB"],
      [999_999, "1.0 MB"],
      [999_949_999, "999.9 MB"],
      [999_999_999, "1.0 GB"],
    ] as const) {
      t.view.render(S({ status: "running", phase: "downloading", done: n }));
      expect(t.text().textContent).toBe(`Downloading ${want}`);
    }
  });

  it("a throwing getter shows the unavailable text and does not throw", () => {
    const t = setup();
    const bad = {
      get status(): string {
        throw new Error("x");
      },
    };
    expect(() => t.view.render(bad as unknown as IndexViewState)).not.toThrow();
    expect(t.text().textContent).toBe("Indexing isn't available right now.");
    expect(t.cancel().hidden).toBe(true);
  });

  it("an unconfirmed cancel is announced again (the key differs from plain cancelling)", () => {
    const t = setup();
    t.view.render(S({ status: "cancelling" }));
    expect(t.live().textContent).toBe("Cancelling indexing");
    t.view.render(S({ status: "cancelling", cancelUnconfirmed: true }));
    expect(t.live().textContent).toBe("Still cancelling. This is taking longer than expected.");
    t.view.render(S({ status: "cancelling" }));
    expect(t.live().textContent).toBe("Cancelling indexing");
  });

  it("an empty or non-string label falls back to the default", () => {
    expect(setup({ label: "" }).region().getAttribute("aria-label")).toBe("Code indexing");
    expect(
      setup({ label: 5 as unknown as string })
        .region()
        .getAttribute("aria-label"),
    ).toBe("Code indexing");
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
    userClick(start);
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
    const added = add.mock.calls.filter((c) => c[0] === "click" || c[0] === "keydown");
    expect(added.map((c) => c[0]).sort()).toEqual(["click", "click", "click", "keydown"]);
    t.view.destroy();
    const removed = rem.mock.calls.filter((c) => c[0] === "click" || c[0] === "keydown");
    expect(removed.map((c) => c[1])).toEqual(added.map((c) => c[1]));
    add.mockRestore();
    rem.mockRestore();
  });
});

describe('start and retry (CIB-88, ux-spec 3.4: unavailable offers "Try again")', () => {
  it("an idle view says Start indexing; after a stop or a failure the same button says Try again and starts again", () => {
    const t = setup();
    t.view.render(S({ status: "idle" }));
    expect(t.start().textContent).toBe("Start indexing");
    for (const status of ["cancelled", "failed", "unavailable", "interrupted", "busy"]) {
      t.view.render(S({ status }));
      expect([status, t.start().hidden, t.start().textContent]).toEqual([status, false, "Try again"]);
      userClick(t.start());
    }
    expect(t.onStart).toHaveBeenCalledTimes(5);
  });
  it("a finished index (complete or partial) offers no start at all", () => {
    const t = setup();
    for (const s of [S({ status: "completed" }), S({ status: "completed", partial: true })]) {
      t.view.render(s);
      expect(t.start().hidden).toBe(true);
    }
  });
});

describe("the page's view carries no preview label (CIB-88: the label lives in the preview wrapper only)", () => {
  it("mountIndexView shows state text and never the fixture label, whatever the state says", () => {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = mountIndexView(parent, {
      onStart: () => undefined,
      onCancel: () => undefined,
      onDismiss: () => undefined,
    });
    const root = (parent.firstElementChild as HTMLElement).shadowRoot as ShadowRoot;
    view.render({ status: "running", phase: "indexing", done: 1, total: 2, fixture: true } as never);
    expect(root.textContent).toContain("Indexing 1 of 2 files");
    expect(root.textContent).not.toContain(FIXTURE_LABEL);
    view.destroy();
  });
});

describe("CIB-99: a finished view can be dismissed", () => {
  const key = (init: KeyboardEventInit, trusted = true) => {
    const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    if (trusted) Object.defineProperty(e, "isTrusted", { value: true });
    document.dispatchEvent(e);
    return e;
  };

  it.each<[IndexViewState, boolean, boolean]>([
    // [state, Dismiss shown, Start (Try again) shown]
    [S({ status: "idle" }), true, true],
    [S({ status: "completed" }), true, false],
    [S({ status: "completed", partial: true }), true, false],
    [S({ status: "cancelled" }), true, true],
    [S({ status: "failed" }), true, true],
    [S({ status: "unavailable" }), false, true],
    [S({ status: "starting" }), false, false],
    [S({ status: "running", phase: "indexing", done: 1, total: 2 }), false, false],
    [S({ status: "cancelling" }), false, false],
  ])(
    "%j: Dismiss shown %s, Start or Try again shown %s (never after complete or partial: ADR-0007 A9)",
    (state, dismiss, start) => {
      const t = setup();
      t.view.render(state);
      expect(t.dismiss().hidden).toBe(!dismiss);
      expect(t.dismiss().textContent).toBe("Dismiss");
      expect(t.start().hidden).toBe(!start);
    },
  );

  it("a trusted click on Dismiss asks the owner to remove the view; a script's click does nothing", () => {
    const t = setup();
    t.view.render(S({ status: "completed", partial: true }));
    t.dismiss().click();
    expect(t.onDismiss).not.toHaveBeenCalled();
    userClick(t.dismiss());
    expect(t.onDismiss).toHaveBeenCalledTimes(1);
  });

  it("Escape dismisses a finished view, not a running one, and not for a script, a modifier, a repeat or another key", () => {
    const t = setup();
    t.view.render(S({ status: "running", phase: "indexing" }));
    key({ key: "Escape" });
    expect(t.onDismiss).not.toHaveBeenCalled();
    t.view.render(S({ status: "completed" }));
    key({ key: "Escape" }, false);
    key({ key: "Escape", shiftKey: true });
    key({ key: "Escape", repeat: true });
    key({ key: "Enter" });
    expect(t.onDismiss).not.toHaveBeenCalled();
    const e = key({ key: "Escape" });
    expect(t.onDismiss).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(false); // the page's own Escape is never taken away
  });

  it("destroy removes the Escape listener", () => {
    const t = setup();
    t.view.render(S({ status: "cancelled" }));
    t.view.destroy();
    key({ key: "Escape" });
    expect(t.onDismiss).not.toHaveBeenCalled();
  });
});
