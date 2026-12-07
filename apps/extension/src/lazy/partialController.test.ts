import { describe, expect, it, vi } from "vitest";
import { answer, FakeClick, PATH, SHA, SHA2, setup, URL_B } from "../../tests/definition-controller-fixture";
import type { IdentifiedOutcome, Notice } from "./definitionController";
import { commit, mint, type VerifiedNav } from "./navigate";

// MOCK/UNIT ONLY: real gesture, mint and commit; fake sinks. A Tier A hit from a partial index is LABELLED and, for another file,
// needs an explicit [Open]: the capability is minted at the Open click (a plain trusted click, via "row"), never at the Cmd-click.
const partialAnswer = (target: { path: string; line: number }, identity: unknown = { sha: SHA, path: PATH }) =>
  ({ ...answer(target, identity), partial: true }) as IdentifiedOutcome;
const LABEL = "Partial index: definition at src/b.ts, line 7.";
const plain = (over: Record<string, unknown> = {}) => new FakeClick({ metaKey: false, ...over });

function partialNotice(w: { notices: Notice[] }): Extract<Notice, { kind: "partial" }> {
  const n = w.notices.at(-1);
  if (n?.kind !== "partial") throw new Error(`expected the partial notice, got ${JSON.stringify(n)}`);
  return n;
}
const crossFile = () => Promise.resolve(partialAnswer({ path: "src/b.ts", line: 7 }));

describe("Tier A hit from a partial index: another file", () => {
  it("shows the label with an Open action and does nothing else: no mint, no sink, no scroll", async () => {
    const mintSpy = vi.fn(mint);
    const { w, controller } = setup(crossFile, { mint: mintSpy });
    expect(await controller.onClick(new FakeClick())).toBe("partial");
    const n = partialNotice(w);
    expect(n.text).toBe(LABEL);
    expect(typeof n.follow).toBe("function");
    expect(mintSpy).not.toHaveBeenCalled();
    expect(w.navigated).toEqual([]);
    expect(w.scrolled).toEqual([]);
    expect(w.jumps).toEqual([]);
  });

  it("Open mints at the click with via row, commits with user activation, and navigates once to the same-commit URL", async () => {
    const mintSpy = vi.fn(mint);
    const { w, controller } = setup(crossFile, { mint: mintSpy });
    await controller.onClick(new FakeClick());
    partialNotice(w).follow?.(plain());
    expect(mintSpy).toHaveBeenCalledTimes(1);
    expect(mintSpy.mock.calls[0]?.[0]).toMatchObject({
      via: "row",
      binding: { sha: SHA, path: PATH },
      target: { path: "src/b.ts", line: 7 },
    });
    expect(w.navigated).toEqual([URL_B]);
  });

  it("Open is used once: a second Open reaches no sink", async () => {
    const { w, controller } = setup(crossFile);
    await controller.onClick(new FakeClick());
    const follow = partialNotice(w).follow;
    follow?.(plain());
    follow?.(plain());
    expect(w.navigated).toEqual([URL_B]);
  });

  it("a VerifiedNav minted for Open cannot be committed twice", async () => {
    let nav: VerifiedNav | null = null;
    const { w, deps, controller } = setup(crossFile, {
      mint: (input, d) => {
        const m = mint(input, d);
        if (m?.kind === "verified-nav") nav = m;
        return m;
      },
    });
    await controller.onClick(new FakeClick());
    partialNotice(w).follow?.(plain());
    expect(w.navigated).toEqual([URL_B]);
    const again = commit(nav as unknown as VerifiedNav, {
      readHint: deps.readHint,
      readRoute: deps.readRoute,
      isActive: deps.isActive,
      sink: (u) => w.navigated.push(u),
    });
    expect(again).toBe(false);
    expect(w.navigated).toEqual([URL_B]);
  });

  it.each([
    ["an untrusted click", () => plain({ isTrusted: false })],
    ["a Cmd-click (a definition gesture is not an Open)", () => new FakeClick()],
    ["a click of another button", () => plain({ button: 1 })],
    ["a click with Shift", () => plain({ shiftKey: true })],
    ["an already-handled click", () => plain({ defaultPrevented: true })],
  ])("%s reaches no sink", async (_n, event) => {
    const { w, controller } = setup(crossFile);
    await controller.onClick(new FakeClick());
    partialNotice(w).follow?.(event());
    expect(w.navigated).toEqual([]);
  });

  it("a click without user activation reaches no sink", async () => {
    const { w, controller } = setup(crossFile);
    await controller.onClick(new FakeClick());
    w.active = false;
    partialNotice(w).follow?.(plain());
    expect(w.navigated).toEqual([]);
  });

  it("a click after the page identity drifted reaches no sink and shows the stale chip", async () => {
    const { w, controller } = setup(crossFile);
    await controller.onClick(new FakeClick());
    w.hint = { sha: SHA2, path: PATH };
    partialNotice(w).follow?.(plain());
    expect(w.navigated).toEqual([]);
    expect(w.chips).toHaveLength(1);
    w.hint = { sha: SHA, path: "src/other.ts" }; // another displayed file
    partialNotice(w).follow?.(plain());
    expect(w.navigated).toEqual([]);
  });

  it("a click after the page lost its hint (route change, in-app navigation) reaches no sink and shows the stale chip", async () => {
    const { w, controller } = setup(crossFile);
    await controller.onClick(new FakeClick());
    w.hint = null;
    partialNotice(w).follow?.(plain());
    expect(w.navigated).toEqual([]);
    expect(w.chips).toHaveLength(1);
  });

  it("a click after destroy reaches no sink", async () => {
    const { w, controller } = setup(crossFile);
    await controller.onClick(new FakeClick());
    const follow = partialNotice(w).follow;
    controller.destroy();
    follow?.(plain());
    expect(w.navigated).toEqual([]);
  });

  it("an Open whose sink throws is reported as uncertain, never as a clean success", async () => {
    const { w, controller } = setup(crossFile, {
      navigate: () => {
        throw new Error("sink");
      },
    });
    await controller.onClick(new FakeClick());
    const follow = partialNotice(w).follow;
    follow?.(plain());
    expect(w.notices.at(-1)).toMatchObject({ kind: "unavailable", text: "Navigation may not have completed." });
  });
});

describe("Tier A hit from a partial index: the same file", () => {
  it("scrolls at once, remembers the jump, shows the label and offers no Open and no navigation", async () => {
    const { w, controller } = setup(() => Promise.resolve(partialAnswer({ path: PATH, line: 12 })));
    expect(await controller.onClick(new FakeClick())).toBe("scrolled");
    expect(w.scrolled).toEqual([12]);
    expect(w.jumps).toEqual([{ line: 3, start: 4 }]);
    const n = partialNotice(w);
    expect(n.text).toBe(`Partial index: definition at ${PATH}, line 12.`);
    expect(n.follow).toBeUndefined();
    expect(w.navigated).toEqual([]);
  });
});

describe("a partial hit is checked like any answer", () => {
  it("a drifted page shows the stale chip, not the label", async () => {
    const { w, controller } = setup(crossFile);
    w.hint = { sha: SHA2, path: PATH };
    expect(await controller.onClick(new FakeClick())).toBe("stale");
    expect(w.notices).toEqual([]);
  });

  it("a reply that names another commit or file is stale, never labelled", async () => {
    for (const identity of [
      { sha: SHA2, path: PATH },
      { sha: SHA, path: "src/z.ts" },
    ]) {
      const { w, controller } = setup(() => Promise.resolve(partialAnswer({ path: "src/b.ts", line: 7 }, identity)));
      expect(await controller.onClick(new FakeClick())).toBe("stale");
      expect(w.notices).toEqual([]);
      expect(w.navigated).toEqual([]);
    }
  });

  it("a malformed identity or target is unavailable", async () => {
    for (const out of [
      partialAnswer({ path: "src/b.ts", line: 7 }, { sha: "x", path: PATH }),
      partialAnswer({ path: "src/b.ts", line: 1.5 }),
    ]) {
      const { w, controller } = setup(() => Promise.resolve(out));
      expect(await controller.onClick(new FakeClick())).toBe("unavailable");
      expect(w.notices.at(-1)).toMatchObject({ kind: "unavailable" });
    }
  });

  it("a miss from a partial shard stays the partial-index message, never 'No definition found'", async () => {
    const { w, controller } = setup(() => Promise.resolve({ kind: "incomplete", identity: { sha: SHA, path: PATH } }));
    expect(await controller.onClick(new FakeClick())).toBe("incomplete");
    expect(w.notices).toEqual([{ kind: "incomplete", text: "Not found in this version's partial index." }]);
  });

  it("a miss from a partial shard after the page drifted shows the stale chip", async () => {
    const { w, controller } = setup(() => Promise.resolve({ kind: "incomplete", identity: { sha: SHA2, path: PATH } }));
    expect(await controller.onClick(new FakeClick())).toBe("stale");
    expect(w.notices).toEqual([]);
  });
});
