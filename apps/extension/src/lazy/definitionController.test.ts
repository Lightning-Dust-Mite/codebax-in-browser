import { describe, expect, it } from "vitest";
import { answer, deferred, FakeClick, PATH, SHA, setup, URL_B } from "../../tests/definition-controller-fixture";
import {
  INCOMPLETE_TEXT,
  NO_DEFINITION_TEXT,
  OFFER_LABEL,
  UNAVAILABLE_TEXT,
  UNINDEXED_TEXT,
  UNREADABLE_TEXT,
} from "./definitionController";
import { mint } from "./navigate";

// MOCK/UNIT ONLY: real gesture, mint and commit; fake sinks. No real browser, no real GitHub DOM.
describe("definition controller: behaviour", () => {
  it("a Cmd-click on a cross-file definition navigates once, through the sink, to the same-commit URL", async () => {
    const { w, controller, lookupAt } = setup();
    const click = new FakeClick();
    expect(await controller.onClick(click)).toBe("navigated");
    expect(w.navigated).toEqual([URL_B]);
    expect(lookupAt).toHaveBeenCalledTimes(1);
    expect(lookupAt).toHaveBeenCalledWith(10, 20);
    expect(click.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("a trusted Cmd-click whose handler called preventDefault still navigates (the guard gets a frozen snapshot)", async () => {
    const seen: unknown[] = [];
    const { w, controller } = setup(undefined, {
      mint: (input, d) => {
        seen.push(input.event);
        return mint(input, d);
      },
    });
    const click = new FakeClick();
    expect(await controller.onClick(click)).toBe("navigated");
    expect(click.defaultPrevented).toBe(true); // the live event WAS handled...
    expect(w.navigated).toEqual([URL_B]); // ...and the jump still happened
    const snap = seen[0] as { defaultPrevented: boolean };
    expect(snap).not.toBe(click);
    expect(Object.isFrozen(snap)).toBe(true);
    expect(snap.defaultPrevented).toBe(false); // captured before preventDefault
  });

  it("calls preventDefault synchronously, before the lookup settles and before any navigation", async () => {
    const d = deferred<ReturnType<typeof answer>>();
    const { w, controller, lookupAt } = setup(() => d.promise);
    const click = new FakeClick();
    const pending = controller.onClick(click);
    expect(click.preventDefault).toHaveBeenCalledTimes(1); // no await has happened yet
    expect(lookupAt).toHaveBeenCalledTimes(1);
    expect(w.navigated).toEqual([]);
    d.resolve(answer({ path: "src/b.ts", line: 7 }));
    expect(await pending).toBe("navigated");
  });

  it("a same-file target scrolls, remembers where the user jumped from, and never reaches the sink", async () => {
    const { w, controller } = setup(() => Promise.resolve(answer({ path: PATH, line: 12 })));
    expect(await controller.onClick(new FakeClick())).toBe("scrolled");
    expect(w.scrolled).toEqual([12]);
    expect(w.jumps).toEqual([{ line: 3, start: 4 }]);
    expect(w.navigated).toEqual([]);
  });

  it("an unindexed version says so and offers to index it; the offer calls onAdvanced only when activated", async () => {
    const { w, controller } = setup(() => Promise.resolve({ kind: "unindexed" }));
    expect(await controller.onClick(new FakeClick())).toBe("unindexed");
    const n = w.notices[0];
    if (n?.kind !== "unindexed") throw new Error("expected the unindexed notice");
    expect(n.text).toBe(UNINDEXED_TEXT);
    expect(n.offer.label).toBe(OFFER_LABEL);
    expect(w.advanced).toBe(0);
    n.offer.run();
    expect(w.advanced).toBe(1);
    expect(w.navigated).toEqual([]);
  });

  it("a partial index says so in one message with no offer: not 'No definition found', no navigation, no sink", async () => {
    const { w, controller, lookupAt } = setup(() =>
      Promise.resolve({ kind: "incomplete", identity: { sha: SHA, path: PATH } }),
    );
    expect(await controller.onClick(new FakeClick())).toBe("incomplete");
    expect(lookupAt).toHaveBeenCalledTimes(1);
    expect(w.notices).toEqual([{ kind: "incomplete", text: INCOMPLETE_TEXT }]);
    expect(INCOMPLETE_TEXT).toBe("Not found in this version's partial index.");
    expect(w.notices[0]).not.toHaveProperty("offer");
    expect(w.navigated).toEqual([]);
    expect(w.scrolled).toEqual([]);
    expect(w.advanced).toBe(0);
    expect(w.chips).toEqual([]);
  });

  it("an offer used after destroy does nothing", async () => {
    const { w, controller } = setup(() => Promise.resolve({ kind: "unindexed" }));
    await controller.onClick(new FakeClick());
    controller.destroy();
    const n = w.notices[0];
    if (n?.kind !== "unindexed") throw new Error("expected the unindexed notice");
    n.offer.run();
    expect(w.advanced).toBe(0);
  });

  it("no page hint: shows the stale chip, sends nothing, and refreshes only when the chip is activated", async () => {
    const { w, controller, lookupAt } = setup();
    w.hint = null;
    const click = new FakeClick();
    expect(await controller.onClick(click)).toBe("needs-reload");
    expect(click.preventDefault).toHaveBeenCalledTimes(1);
    expect(lookupAt).not.toHaveBeenCalled();
    expect(w.chips).toHaveLength(1);
    expect(w.refreshed).toBe(0);
    w.chips[0]?.onRefresh();
    expect(w.refreshed).toBe(1);
    controller.destroy();
    w.chips[0]?.onRefresh();
    expect(w.refreshed).toBe(1); // a chip outliving the controller refreshes nothing
  });

  it("a worker 'stale' answer shows the stale chip and never navigates", async () => {
    const { w, controller } = setup(() => Promise.resolve({ kind: "stale" }));
    expect(await controller.onClick(new FakeClick())).toBe("stale");
    expect(w.chips).toHaveLength(1);
    expect(w.navigated).toEqual([]);
  });

  it("a failed lookup is 'unavailable': a message, no navigation, no retry", async () => {
    const { w, controller, lookupAt } = setup(() => Promise.reject(new Error("closed")));
    expect(await controller.onClick(new FakeClick())).toBe("unavailable");
    expect(w.notices).toEqual([{ kind: "unavailable", text: UNAVAILABLE_TEXT }]);
    expect(w.navigated).toEqual([]);
    expect(lookupAt).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no target", () => Promise.resolve(answer(null))],
    ["external", () => Promise.resolve({ kind: "external" as const })],
    ["abstain", () => Promise.resolve({ kind: "abstain" as const })],
    ["no symbol", () => Promise.resolve({ kind: "no-symbol" as const })],
  ])("%s: says no definition, never navigates", async (_n, outcome) => {
    const { w, controller } = setup(outcome);
    expect(await controller.onClick(new FakeClick())).toBe("no-definition");
    expect(w.notices).toEqual([{ kind: "no-definition", text: NO_DEFINITION_TEXT }]);
    expect(w.navigated).toEqual([]);
  });

  it.each([
    ["an unreadable row", { kind: "unsupported-dom" as const, reason: "text-mismatch" as const }],
    ["no line", { kind: "unsupported-dom" as const, reason: "no-line" as const }],
  ])("%s under the pointer says so, never navigates (CIB-85)", async (_n, outcome) => {
    const { w, controller } = setup(() => Promise.resolve(outcome));
    expect(await controller.onClick(new FakeClick())).toBe("unreadable");
    expect(w.notices).toEqual([{ kind: "unavailable", text: UNREADABLE_TEXT }]);
    expect(w.navigated).toEqual([]);
    expect(w.chips).toEqual([]);
  });

  it.each([
    ["a comment", { kind: "unsupported-dom" as const, reason: "comment" as const }],
    // CIB-88: the line WAS readable (whitespace, punctuation, a number): a click there says nothing. A string literal never navigates (ADR-0004).
    ["no token (whitespace, punctuation, a number)", { kind: "no-token" as const }],
    ["a string literal", { kind: "unsupported-dom" as const, reason: "string" as const }],
    ["a non-blob route", { kind: "not-a-blob-route" as const }],
  ])("%s stays silent", async (_n, outcome) => {
    const { w, controller } = setup(() => Promise.resolve(outcome));
    expect(await controller.onClick(new FakeClick())).toBe("silent");
    expect(w.notices).toEqual([]);
    expect(w.chips).toEqual([]);
  });

  it("a Ctrl-click navigates when the platform is not a Mac", async () => {
    const { w, controller } = setup(undefined, { isMac: false });
    expect(await controller.onClick(new FakeClick({ metaKey: false, ctrlKey: true }))).toBe("navigated");
    expect(w.navigated).toEqual([URL_B]);
  });

  it("a newer notice replaces the previous one", async () => {
    const { w, controller } = setup(() => Promise.resolve({ kind: "external" }));
    await controller.onClick(new FakeClick());
    await controller.onClick(new FakeClick());
    expect(w.noticeHandles.map((h) => h.destroyed)).toEqual([true, false]);
  });
});
