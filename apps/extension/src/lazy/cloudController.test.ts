import { describe, expect, it, vi } from "vitest";
import { answer, FakeClick, PATH, SHA, SHA2, setup, URL_B } from "../../tests/definition-controller-fixture";
import type { IdentifiedOutcome, Notice } from "./definitionController";
import { mint } from "./navigate";

// MOCK/UNIT ONLY: a cloud answer (computed on a server, not checked on this device) is only OFFERED. Nothing navigates, scrolls or mints
// until the user's own plain click on Open, for another file and for the same file alike.
const cloudAnswer = (target: { path: string; line: number }, identity: unknown = { sha: SHA, path: PATH }) =>
  ({ ...answer(target, identity), cloud: true }) as IdentifiedOutcome;
const LABEL = "Cloud answer, not checked on this device: src/b.ts, line 7.";
const plain = (over: Record<string, unknown> = {}) => new FakeClick({ metaKey: false, ...over });

function cloudNotice(w: { notices: Notice[] }): Extract<Notice, { kind: "cloud" }> {
  const n = w.notices.at(-1);
  if (n?.kind !== "cloud") throw new Error(`expected the cloud notice, got ${JSON.stringify(n)}`);
  return n;
}
const crossFile = () => Promise.resolve(cloudAnswer({ path: "src/b.ts", line: 7 }));
const sameFile = () => Promise.resolve(cloudAnswer({ path: PATH, line: 9 }));

describe("a cloud answer", () => {
  it("is labelled, never says indexed or verified, and does nothing else", async () => {
    const mintSpy = vi.fn(mint);
    const { w, controller } = setup(crossFile, { mint: mintSpy });
    expect(await controller.onClick(new FakeClick())).toBe("cloud");
    const n = cloudNotice(w);
    expect(n.text).toBe(LABEL);
    expect(n.text).not.toMatch(/index|verified/i);
    expect(typeof n.follow).toBe("function");
    expect(mintSpy).not.toHaveBeenCalled();
    expect(w.navigated).toEqual([]);
    expect(w.scrolled).toEqual([]);
    expect(w.jumps).toEqual([]);
  });

  it("another file: Open mints once at the click (via row) and navigates to the same-commit URL", async () => {
    const mintSpy = vi.fn(mint);
    const { w, controller } = setup(crossFile, { mint: mintSpy });
    await controller.onClick(new FakeClick());
    const { follow } = cloudNotice(w);
    follow?.(plain());
    follow?.(plain());
    expect(mintSpy).toHaveBeenCalledTimes(1);
    expect(mintSpy.mock.calls[0]?.[0]).toMatchObject({ via: "row", binding: { sha: SHA, path: PATH } });
    expect(w.navigated).toEqual([URL_B]);
  });

  it("the same file is offered too: no scroll at the Cmd-click, a scroll only at Open", async () => {
    const { w, controller } = setup(sameFile);
    expect(await controller.onClick(new FakeClick())).toBe("cloud");
    expect(w.scrolled).toEqual([]);
    expect(w.jumps).toEqual([]);
    cloudNotice(w).follow?.(plain());
    expect(w.scrolled).toEqual([9]);
  });

  it.each([
    ["an untrusted click", () => plain({ isTrusted: false })],
    ["a Cmd-click", () => new FakeClick()],
    ["a click with Shift", () => plain({ shiftKey: true })],
  ])("%s on Open reaches no sink", async (_n, event) => {
    const { w, controller } = setup(crossFile);
    await controller.onClick(new FakeClick());
    cloudNotice(w).follow?.(event());
    expect(w.navigated).toEqual([]);
  });

  it("Open after the page drifted reaches no sink and shows the stale chip", async () => {
    const { w, controller } = setup(crossFile);
    await controller.onClick(new FakeClick());
    w.hint = { sha: SHA2, path: PATH };
    cloudNotice(w).follow?.(plain());
    expect(w.navigated).toEqual([]);
    expect(w.chips).toHaveLength(1);
  });

  it("a reply naming another commit than the page shows is stale, never offered", async () => {
    const { w, controller } = setup(() =>
      Promise.resolve(cloudAnswer({ path: "src/b.ts", line: 7 }, { sha: SHA2, path: PATH })),
    );
    expect(await controller.onClick(new FakeClick())).toBe("stale");
    expect(w.notices).toEqual([]);
  });
});
