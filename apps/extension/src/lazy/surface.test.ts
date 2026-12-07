// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { mountIndexProgress } from "./indexProgressView";
import { showNotice } from "./notice";
import { mountPanel } from "./panelHost";
import { createStaleChip } from "./staleChip";
import { clearError, present } from "./surface";

// MOCK/UNIT ONLY (happy-dom has no layout): placement is proven in the hosted real-Chrome run and the live run, not here.
// CIB-88: at most one message surface exists; error (0) > progress (1) > result (2) > offer (3).

afterEach(() => document.body.replaceChildren());

const hosts = (): Element[] => [...document.body.children];
function dummy(log: string[], name: string) {
  return () => {
    const h = document.createElement("div");
    document.body.append(h);
    return {
      destroy() {
        if (!h.isConnected) return;
        log.push(name);
        h.remove();
      },
    };
  };
}

describe("present: one message at a time", () => {
  it("drops a worse message while a better one is shown, and replaces it with an equal or better one", () => {
    const log: string[] = [];
    const progress = present(1, dummy(log, "progress"));
    expect(progress).not.toBeNull();
    expect(present(2, dummy(log, "result"))).toBeNull();
    expect(present(3, dummy(log, "offer"))).toBeNull();
    expect(hosts()).toHaveLength(1);
    expect(present(1, dummy(log, "progress2"))).not.toBeNull();
    expect(log).toEqual(["progress"]);
    expect(present(0, dummy(log, "error"))).not.toBeNull();
    expect(log).toEqual(["progress", "progress2"]);
    expect(hosts()).toHaveLength(1);
  });
  it("frees the slot when the shown message is destroyed", () => {
    const log: string[] = [];
    const first = present(0, dummy(log, "a"));
    first?.h.destroy();
    first?.h.destroy();
    expect(log).toEqual(["a"]);
    expect(present(3, dummy(log, "offer"))).not.toBeNull();
  });
  it("a message whose host left the page blocks nothing", () => {
    const log: string[] = [];
    present(0, dummy(log, "gone"));
    document.body.replaceChildren();
    expect(present(3, dummy(log, "offer"))).not.toBeNull();
    expect(log).toEqual([]);
  });
  it("the shown message can lower its rank (a finished job no longer outranks a result)", () => {
    const log: string[] = [];
    const job = present(1, dummy(log, "job"));
    expect(present(2, dummy(log, "result"))).toBeNull();
    if (job !== null) job.rank = 2;
    expect(present(2, dummy(log, "result"))).not.toBeNull();
    expect(log).toEqual(["job"]);
  });
});

describe("clearError: an error holds the slot only until the user's next gesture", () => {
  it("destroys a shown error, never a progress, result or offer", () => {
    const log: string[] = [];
    present(0, dummy(log, "error"));
    clearError();
    expect(log).toEqual(["error"]);
    expect(hosts()).toHaveLength(0);
    for (const rank of [1, 2, 3]) {
      present(rank, dummy(log, `r${rank}`));
      clearError();
      expect(hosts()).toHaveLength(1);
      hosts()[0]?.remove();
    }
    expect(log).toEqual(["error"]);
    clearError(); // nothing shown: nothing happens
  });
});

describe("the message surfaces share the one slot", () => {
  const offer = { kind: "unindexed" as const, text: "t", offer: { label: "Index this version", run: () => undefined } };
  it("an offer is dropped while a result notice is up, and a stale chip replaces any notice", () => {
    showNotice(document.body, { kind: "no-definition", text: "No definition found." });
    showNotice(document.body, offer);
    expect(hosts()).toHaveLength(1);
    expect(hosts()[0]?.shadowRoot?.textContent).toContain("No definition found.");
    createStaleChip({ parent: document.body, onRefresh: () => undefined });
    expect(hosts()).toHaveLength(1);
    expect(hosts()[0]?.shadowRoot?.textContent).toContain("out of date");
    showNotice(document.body, { kind: "no-definition", text: "later" });
    expect(hosts()).toHaveLength(1);
    expect(hosts()[0]?.shadowRoot?.textContent).toContain("out of date");
  });
  it("a notice dismissed by the user frees the slot", () => {
    const h = showNotice(document.body, { kind: "no-definition", text: "x" });
    h.destroy();
    showNotice(document.body, offer);
    expect(hosts()).toHaveLength(1);
  });
});

describe("placement: each message surface is fixed to the bottom right of the viewport on its own host", () => {
  const fixedCorner = /:host\{[^}]*position:fixed;[^}]*right:16px;[^}]*bottom:16px/;
  const style = (host: Element | undefined) => host?.shadowRoot?.querySelector("style")?.textContent ?? "";
  it("notice, stale chip, indexing view and usages panel", () => {
    const n = showNotice(document.body, { kind: "no-definition", text: "x" });
    expect(style(hosts()[0])).toMatch(fixedCorner);
    n.destroy();
    createStaleChip({ parent: document.body, onRefresh: () => undefined }).destroy();
    const chip = createStaleChip({ parent: document.body, onRefresh: () => undefined });
    expect(style(chip.host)).toMatch(fixedCorner);
    chip.destroy();
    const view = mountIndexProgress(document.body, {
      onStart: () => undefined,
      onCancel: () => undefined,
      onDismiss: () => undefined,
      fixture: false,
    });
    expect(style(hosts()[0])).toMatch(fixedCorner);
    view.destroy();
    const panel = mountPanel(document.body, {
      shadow: "open",
      onJump: () => undefined,
      onClose: () => undefined,
      onMore: () => undefined,
    });
    expect(style(panel.host)).toMatch(fixedCorner);
  });
});
