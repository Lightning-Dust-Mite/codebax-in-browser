import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { answer, deferred, FakeClick, PATH, SHA, SHA2, setup, URL_B } from "../../tests/definition-controller-fixture";
import { type IdentifiedOutcome, UNAVAILABLE_TEXT, UNCERTAIN_TEXT } from "./definitionController";
import { commit, mint, type VerifiedNav } from "./navigate";

// NEGATIVE CONTROLS. Each case must leave the navigation sink uncalled (or called exactly once, where stated).
const B = { path: "src/b.ts", line: 7 };

describe("definition controller: gesture", () => {
  it.each([
    ["a plain click", {}, { metaKey: false }],
    ["Ctrl on a Mac", {}, { metaKey: false, ctrlKey: true }],
    ["Cmd and Ctrl together", {}, { ctrlKey: true }],
    ["Alt (usages gesture)", {}, { metaKey: false, altKey: true }],
    ["Cmd+Shift", {}, { shiftKey: true }],
    ["a middle button", {}, { button: 1 }],
    ["a non-trusted (synthetic) event", {}, { isTrusted: false }],
    ["an already-handled event", {}, { defaultPrevented: true }],
    ["a non-boolean modifier", {}, { metaKey: "yes" }],
  ])("%s is ignored: untouched, no lookup, no navigation", async (_n, _o, fields) => {
    const { w, controller, lookupAt } = setup();
    const click = new FakeClick(fields);
    expect(await controller.onClick(click)).toBe("ignored");
    expect(click.preventDefault).not.toHaveBeenCalled();
    expect(lookupAt).not.toHaveBeenCalled();
    expect(w.navigated).toEqual([]);
    expect(w.notices).toEqual([]);
  });

  it("an event whose getter throws is ignored", async () => {
    const { w, controller, lookupAt } = setup();
    const click = new FakeClick();
    Object.defineProperty(click, "metaKey", {
      get() {
        throw new Error("hostile getter");
      },
    });
    expect(await controller.onClick(click)).toBe("ignored");
    expect(lookupAt).not.toHaveBeenCalled();
    expect(w.navigated).toEqual([]);
  });

  it("a preventDefault that throws does not stop a trusted gesture from being answered", async () => {
    const { w, controller } = setup();
    const click = new FakeClick();
    click.preventDefault.mockImplementation(() => {
      throw new Error("frozen event");
    });
    expect(await controller.onClick(click)).toBe("navigated");
    expect(w.navigated).toEqual([URL_B]);
  });
});

describe("definition controller: activation", () => {
  it("without user activation the sink is never called", async () => {
    const { w, controller } = setup();
    w.active = false;
    expect(await controller.onClick(new FakeClick())).toBe("unavailable");
    expect(w.navigated).toEqual([]);
    expect(w.notices).toEqual([{ kind: "unavailable", text: UNAVAILABLE_TEXT }]);
  });

  it("activation that is spent by the first jump does not authorize a second click", async () => {
    const { w, controller } = setup(undefined, {
      navigate: (url) => {
        w.navigated.push(url);
        w.active = false; // the page consumed the activation
      },
    });
    expect(await controller.onClick(new FakeClick())).toBe("navigated");
    expect(await controller.onClick(new FakeClick())).toBe("unavailable");
    expect(w.navigated).toEqual([URL_B]);
  });

  it("a replayed capability is refused by the guard: the sink is called once", async () => {
    const minted: VerifiedNav[] = [];
    const { w, deps, controller } = setup(undefined, {
      mint: (input, d) => {
        const r = mint(input, d);
        if (r?.kind === "verified-nav") minted.push(r);
        return r;
      },
    });
    expect(await controller.onClick(new FakeClick())).toBe("navigated");
    const nav = minted[0];
    if (nav === undefined) throw new Error("expected a minted capability");
    const again = commit(nav, {
      readHint: deps.readHint,
      readRoute: deps.readRoute,
      isActive: () => true,
      sink: (u) => {
        w.navigated.push(u);
      },
    });
    expect(again).toBe(false);
    expect(w.navigated).toEqual([URL_B]);
  });

  it("a forged capability (hand-built, never minted) is refused by the guard", async () => {
    const forged: VerifiedNav = Object.freeze({
      kind: "verified-nav" as const,
      owner: "o",
      repo: "r",
      routeKey: `main/${PATH}`,
      routeSha: undefined,
      sha: SHA,
      path: PATH,
      targetPath: "src/b.ts",
      line: 7,
      url: URL_B,
    });
    const { w, controller } = setup(undefined, { mint: () => forged });
    expect(await controller.onClick(new FakeClick())).toBe("unavailable");
    expect(w.navigated).toEqual([]);
  });

  it("a route that changes between mint and commit is refused", async () => {
    const { w, controller } = setup(undefined, {
      mint: (input, d) => {
        const r = mint(input, d);
        w.route = { owner: "o", repo: "r", key: "main/src/other.ts" };
        return r;
      },
    });
    expect(await controller.onClick(new FakeClick())).toBe("unavailable");
    expect(w.navigated).toEqual([]);
  });
});

describe("definition controller: identity", () => {
  it.each([
    ["a different sha", { sha: SHA2, path: PATH }],
    ["a different path", { sha: SHA, path: "src/other.ts" }],
    ["a path that only suffix-matches", { sha: SHA, path: `x/${PATH}` }],
  ])("a reply for %s is stale: chip, mint never called, no navigation", async (_n, identity) => {
    const spy = vi.fn(mint);
    const { w, controller } = setup(() => Promise.resolve(answer(B, identity)), { mint: spy });
    expect(await controller.onClick(new FakeClick())).toBe("stale");
    expect(spy).not.toHaveBeenCalled();
    expect(w.chips).toHaveLength(1);
    expect(w.navigated).toEqual([]);
    expect(w.scrolled).toEqual([]);
  });

  it("the page showing another commit when the reply arrives (stale click-time hint) is refused", async () => {
    const d = deferred<IdentifiedOutcome>();
    const { w, controller } = setup(() => d.promise);
    const pending = controller.onClick(new FakeClick());
    w.hint = { sha: SHA2, path: PATH }; // a push + same-URL navigation while the lookup was in flight
    d.resolve(answer(B));
    expect(await pending).toBe("stale");
    expect(w.navigated).toEqual([]);
  });

  it("the hint vanishing while the lookup is in flight is refused", async () => {
    const d = deferred<IdentifiedOutcome>();
    const { w, controller } = setup(() => d.promise);
    const pending = controller.onClick(new FakeClick());
    w.hint = null;
    d.resolve(answer(B));
    expect(await pending).toBe("stale");
    expect(w.navigated).toEqual([]);
  });

  it("a same-file answer with the wrong identity does not scroll", async () => {
    const { w, controller } = setup(() => Promise.resolve(answer({ path: PATH, line: 9 }, { sha: SHA2, path: PATH })));
    expect(await controller.onClick(new FakeClick())).toBe("stale");
    expect(w.scrolled).toEqual([]);
    expect(w.jumps).toEqual([]);
  });

  it.each([
    "../x",
    "src/../x",
    "//evil.example/x",
    "https://evil.example/x",
    "src\\b.ts",
    "%2e%2e/x",
    "src/%2Fb.ts",
    "",
    "/",
  ])("a target path %j never reaches the sink", async (target) => {
    const { w, controller } = setup(() => Promise.resolve(answer({ path: target, line: 7 })));
    expect(await controller.onClick(new FakeClick())).toBe("unavailable");
    expect(w.navigated).toEqual([]);
    expect(w.scrolled).toEqual([]);
  });
});

describe("definition controller: malformed replies", () => {
  const bad: [string, unknown][] = [
    ["a null outcome", null],
    ["a string outcome", "answer"],
    ["an unknown kind", { kind: "teleport" }],
    ["a refused outcome", { kind: "refused" }],
    ["no identity", { ...answer(B), identity: undefined }],
    ["a null identity", answer(B, null)],
    ["an upper-case sha", answer(B, { sha: SHA.toUpperCase(), path: PATH })],
    ["a short sha", answer(B, { sha: "abc", path: PATH })],
    ["an empty identity path", answer(B, { sha: SHA, path: "" })],
    ["a numeric identity path", answer(B, { sha: SHA, path: 5 })],
    ["a numeric target path", answer({ path: 5 as unknown as string, line: 7 })],
    ["line 0", answer({ path: "src/b.ts", line: 0 })],
    ["a fractional line", answer({ path: "src/b.ts", line: 1.5 })],
    ["a NaN line", answer({ path: "src/b.ts", line: Number.NaN })],
    ["an oversized line", answer({ path: "src/b.ts", line: 2_000_000 })],
  ];
  it.each(bad)("%s: unavailable, no navigation, one lookup", async (_n, outcome) => {
    const { w, controller, lookupAt } = setup(() => Promise.resolve(outcome as IdentifiedOutcome));
    expect(await controller.onClick(new FakeClick())).toBe("unavailable");
    expect(w.navigated).toEqual([]);
    expect(w.scrolled).toEqual([]);
    expect(lookupAt).toHaveBeenCalledTimes(1);
  });

  it("a throwing lookup never rejects the listener promise and is not retried", async () => {
    const { w, controller, lookupAt } = setup(() => {
      throw new Error("sync throw");
    });
    expect(await controller.onClick(new FakeClick())).toBe("unavailable");
    expect(lookupAt).toHaveBeenCalledTimes(1);
    expect(w.navigated).toEqual([]);
  });

  it.each([
    [
      "readHint",
      {
        readHint: () => {
          throw new Error("x");
        },
      },
    ],
    [
      "mint",
      {
        mint: () => {
          throw new Error("x");
        },
      },
    ],
    [
      "scrollToLine",
      {
        scrollToLine: () => {
          throw new Error("x");
        },
      },
    ],
  ])("a throwing %s fails closed instead of rejecting", async (_n, over) => {
    const { w, controller } = setup(() => Promise.resolve(answer({ path: PATH, line: 9 })), over);
    await expect(controller.onClick(new FakeClick())).resolves.toBe("unavailable");
    expect(w.navigated).toEqual([]);
  });
});

describe("definition controller: lifecycle", () => {
  it("a second click while one is pending is swallowed: one lookup, one navigation", async () => {
    const d = deferred<IdentifiedOutcome>();
    const { w, controller, lookupAt } = setup(() => d.promise);
    const first = controller.onClick(new FakeClick());
    const second = new FakeClick();
    expect(await controller.onClick(second)).toBe("busy");
    expect(second.preventDefault).toHaveBeenCalledTimes(1); // still a handled gesture: the link does not open
    expect(lookupAt).toHaveBeenCalledTimes(1);
    d.resolve(answer(B));
    expect(await first).toBe("navigated");
    expect(w.navigated).toEqual([URL_B]);
    lookupAt.mockImplementation(() => Promise.resolve(answer(B)));
    expect(await controller.onClick(new FakeClick())).toBe("navigated"); // free again afterwards
    expect(lookupAt).toHaveBeenCalledTimes(2);
  });

  it("destroy mid-flight drops the late answer: nothing navigates, nothing is shown", async () => {
    const d = deferred<IdentifiedOutcome>();
    const { w, controller } = setup(() => d.promise);
    const pending = controller.onClick(new FakeClick());
    controller.destroy();
    d.resolve(answer(B));
    expect(await pending).toBe("dropped");
    expect(w.navigated).toEqual([]);
    expect(w.notices).toEqual([]);
    expect(w.chips).toEqual([]);
  });

  it("destroy removes a shown chip and notice, is idempotent, and later clicks are ignored", async () => {
    const { w, controller, lookupAt } = setup(() => Promise.resolve({ kind: "stale" }));
    await controller.onClick(new FakeClick());
    expect(w.chips[0]?.destroyed).toBe(false);
    controller.destroy();
    controller.destroy();
    expect(w.chips[0]?.destroyed).toBe(true);
    const click = new FakeClick();
    expect(await controller.onClick(click)).toBe("ignored");
    expect(click.preventDefault).not.toHaveBeenCalled();
    expect(lookupAt).toHaveBeenCalledTimes(1);
  });

  it("a sink that throws is reported as uncertain, not as a clean failure, and is not retried", async () => {
    const calls: string[] = [];
    const { w, controller } = setup(undefined, {
      navigate: (url) => {
        calls.push(url);
        throw new Error("sink failed after starting");
      },
    });
    expect(await controller.onClick(new FakeClick())).toBe("uncertain");
    expect(calls).toEqual([URL_B]);
    expect(w.notices).toEqual([{ kind: "unavailable", text: UNCERTAIN_TEXT }]);
  });
});

describe("definition controller: drift, coordinates, token, offer", () => {
  it.each([
    ["unindexed", { kind: "unindexed" as const }],
    ["external", { kind: "external" as const }],
    ["abstain", { kind: "abstain" as const }],
    ["no-symbol", { kind: "no-symbol" as const }],
    ["incomplete", { kind: "incomplete" as const, identity: { sha: SHA, path: PATH } }],
    ["a null-target answer", answer(null)],
  ])("a late %s reply after the page changed shows the chip, not a message", async (_n, outcome) => {
    const d = deferred<IdentifiedOutcome>();
    const { w, controller } = setup(() => d.promise);
    const pending = controller.onClick(new FakeClick());
    w.hint = { sha: SHA2, path: PATH }; // soft navigation / push while the lookup was in flight
    d.resolve(outcome);
    expect(await pending).toBe("stale");
    expect(w.notices).toEqual([]);
    expect(w.chips).toHaveLength(1);
  });

  it.each([
    ["another commit", { sha: SHA2, path: PATH }],
    ["another path", { sha: SHA, path: "src/other.ts" }],
    ["a malformed sha", { sha: "short", path: PATH }],
  ])("an incomplete reply naming %s is stale, never a message", async (_n, identity) => {
    const { w, controller } = setup(() => Promise.resolve({ kind: "incomplete", identity }));
    expect(await controller.onClick(new FakeClick())).toBe("stale");
    expect(w.notices).toEqual([]);
    expect(w.navigated).toEqual([]);
  });

  it("an incomplete message has no action to trigger: inactive user, no sink, no onAdvanced, no mint", async () => {
    const { w, controller } = setup(() => Promise.resolve({ kind: "incomplete", identity: { sha: SHA, path: PATH } }));
    w.active = false;
    expect(await controller.onClick(new FakeClick())).toBe("incomplete");
    expect(w.navigated).toEqual([]);
    expect(w.advanced).toBe(0);
    expect(w.notices.map((n) => n.kind)).toEqual(["incomplete"]);
  });

  it("an untrusted click never asks for an incomplete message", async () => {
    const { w, controller, lookupAt } = setup(() =>
      Promise.resolve({ kind: "incomplete", identity: { sha: SHA, path: PATH } }),
    );
    expect(await controller.onClick(new FakeClick({ isTrusted: false }))).toBe("ignored");
    expect(lookupAt).not.toHaveBeenCalled();
    expect(w.notices).toEqual([]);
  });

  it("destroy while an incomplete lookup is pending shows nothing", async () => {
    const d = deferred<IdentifiedOutcome>();
    const { w, controller } = setup(() => d.promise);
    const pending = controller.onClick(new FakeClick());
    controller.destroy();
    d.resolve({ kind: "incomplete", identity: { sha: SHA, path: PATH } });
    expect(await pending).toBe("dropped");
    expect(w.notices).toEqual([]);
  });

  it("a message reply that names another identity is stale", async () => {
    const { w, controller } = setup(() => Promise.resolve({ kind: "external", identity: { sha: SHA2, path: PATH } }));
    expect(await controller.onClick(new FakeClick())).toBe("stale");
    expect(w.notices).toEqual([]);
  });

  it("a throwing clientX getter is ignored and leaves the controller usable (pending is never set)", async () => {
    const { w, controller, lookupAt } = setup();
    const bad = new FakeClick();
    Object.defineProperty(bad, "clientX", {
      get() {
        throw new Error("hostile getter");
      },
    });
    expect(await controller.onClick(bad)).toBe("ignored");
    expect(lookupAt).not.toHaveBeenCalled();
    expect(await controller.onClick(new FakeClick())).toBe("navigated");
    expect(w.navigated).toEqual([URL_B]);
  });

  it("coordinates are read from the snapshot taken at the start of the click", async () => {
    const { controller, lookupAt } = setup();
    const click = new FakeClick();
    const pending = controller.onClick(click);
    click.clientX = 999;
    await pending;
    expect(lookupAt).toHaveBeenCalledWith(10, 20);
  });

  it.each([
    ["line 0", { line: 0, start: 0, end: 1, text: "x" }],
    ["a negative start", { line: 3, start: -1, end: 1, text: "x" }],
    ["a fractional line", { line: 1.5, start: 0, end: 1, text: "x" }],
    ["an unsafe start", { line: 3, start: 2 ** 60, end: 1, text: "x" }],
  ])("a same-file answer with %s as the token position does not scroll or remember a jump", async (_n, token) => {
    const { w, controller } = setup(() =>
      Promise.resolve({ ...answer({ path: PATH, line: 9 }), token } as IdentifiedOutcome),
    );
    expect(await controller.onClick(new FakeClick())).toBe("unavailable");
    expect(w.scrolled).toEqual([]);
    expect(w.jumps).toEqual([]);
  });

  it("the unindexed offer does nothing without user activation", async () => {
    const { w, controller } = setup(() => Promise.resolve({ kind: "unindexed" }));
    await controller.onClick(new FakeClick());
    const n = w.notices[0];
    if (n?.kind !== "unindexed") throw new Error("expected the unindexed notice");
    w.active = false;
    n.offer.run();
    expect(w.advanced).toBe(0);
    w.active = true;
    n.offer.run();
    expect(w.advanced).toBe(1);
  });
});

describe("definition controller: unwired", () => {
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? walk(p) : [p];
    });

  it("only the chunk wiring (lazy/boot.ts, plus type imports) imports the controller", () => {
    const importers = [...walk(SRC), ...walk(path.join(SRC, "..", "entrypoints"))]
      .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f) && !f.endsWith("definitionController.ts"))
      .filter((f) => /definitionController/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC, f).split(path.sep).join("/"));
    // advancedController.ts, navigateToggle.ts, notice.ts, surface.ts and usagesWiring.ts import only the Notice and Handle TYPES (erased at build); boot.ts is the one runtime importer.
    expect(importers).toEqual([
      "lazy/advancedController.ts",
      "lazy/boot.ts",
      "lazy/navigateToggle.ts",
      "lazy/notice.ts",
      "lazy/surface.ts",
      "lazy/usagesWiring.ts",
    ]);
  });
});
