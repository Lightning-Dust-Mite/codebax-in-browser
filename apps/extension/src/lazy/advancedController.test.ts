// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { captureShadowRoots, rootOf } from "../../tests/support/shadowCapture";
import { ACK_MS, BOUND_MS, createAdvancedController, MAX_FAILED_POLLS, POLL_MS } from "./advancedController";
import type { ChunkOutcome } from "./chunk";
import { HANDLE_VERSION, type HandleRequest } from "./handle";
import { showNotice } from "./notice";
import { createStaleChip } from "./staleChip";

captureShadowRoots(); // the panel's root is closed in production

// MOCK/UNIT ONLY: the handle, the scheduler, the root and every worker reply are fakes built here. Nothing below says anything about a
// real browser, a real page or the real service worker (NOT_VERIFIED).

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";
const PATH = "src/use.ts";
const DECL = "src/decl.ts";
const HREF = `https://github.com/o/r/blob/${SHA}/${PATH}`;
const J1 = "00000000-0000-4000-8000-000000000001";
const ROUTE = { owner: "o", repo: "r", key: `${SHA}/${PATH}`, sha: SHA };

const rowsOf = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ path: "src/u.ts", line: from + i + 1, start: 2, end: 5 }));
const usagesReply = (over: Record<string, unknown> = {}) => ({
  ok: true,
  status: "usages",
  sha: SHA,
  path: DECL,
  state: "usages",
  total: 3,
  page: 0,
  rows: rowsOf(3),
  ...over,
});
const started = { ok: true, status: "started", jobId: J1, sha: SHA, path: PATH };
const job = (extra: Record<string, unknown>) => ({ ok: true, status: "job", jobId: J1, ...extra });

const ANSWER: ChunkOutcome = {
  kind: "answer",
  token: { line: 1, start: 0, end: 3, text: "foo" },
  target: { path: DECL, line: 7, start: 9 },
  identity: { sha: SHA, path: PATH },
};

function defer<T>() {
  let resolve: (v: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function fakeScheduler() {
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  let maxArmed = 0;
  const armed = () => timers.filter((t) => t.live);
  return {
    armed,
    get maxArmed() {
      return maxArmed;
    },
    set(fn: () => void, ms: number): unknown {
      timers.push({ fn, ms, live: true });
      maxArmed = Math.max(maxArmed, armed().length);
      return timers.length - 1;
    },
    clear(id: unknown) {
      const t = timers[id as number];
      if (t) t.live = false;
    },
    fire(ms: number) {
      const t = armed().find((x) => x.ms === ms);
      if (!t) throw new Error(`no armed ${ms} ms timer`);
      t.live = false;
      t.fn();
    },
  };
}

type Net = Partial<Record<HandleRequest["kind"], (m: HandleRequest) => unknown>>;

function setup(net: Net = {}) {
  const state = {
    hint: { sha: SHA, path: PATH } as { sha: string; path: string } | null,
    route: ROUTE as typeof ROUTE | null,
  };
  const sent: HandleRequest[] = [];
  const subscribers: ((k: string) => void)[] = [];
  const handlers: Net = { usages: () => usagesReply(), index: () => started, ...net };
  const handle = {
    v: HANDLE_VERSION as number,
    send: vi.fn(async (m: HandleRequest) => {
      sent.push(m);
      const f = handlers[m.kind];
      return f ? f(m) : { ok: false, reason: "bad-href" };
    }),
    readHint: () => state.hint,
    readRoute: () => state.route,
    session: {
      subscribe: (l: (k: string) => void) => {
        subscribers.push(l);
        return () => {
          subscribers.splice(subscribers.indexOf(l), 1);
        };
      },
    },
    navigate: vi.fn(() => true),
    showStale: vi.fn(),
  };
  const listeners: ((e: unknown) => void)[] = [];
  const root = {
    body: document.body,
    documentElement: document.documentElement,
    addEventListener: (t: string, f: (e: unknown) => void) => {
      if (t === "click") listeners.push(f);
    },
    removeEventListener: (t: string, f: (e: unknown) => void) => {
      const i = listeners.indexOf(f);
      if (t === "click" && i >= 0) listeners.splice(i, 1);
    },
  } as unknown as Document;
  const scheduler = fakeScheduler();
  const locate = vi.fn(async (): Promise<ChunkOutcome> => ANSWER);
  const onIndexed = vi.fn();
  const controller = createAdvancedController({ handle, root, scheduler, getHref: () => HREF, locate, onIndexed });
  const gesture = (over: Record<string, unknown> = {}) => {
    const ev = {
      isTrusted: true,
      button: 0,
      altKey: true,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      defaultPrevented: false,
      clientX: 5,
      clientY: 6,
      preventDefault: vi.fn(),
      ...over,
    };
    for (const l of [...listeners]) l(ev);
    return ev;
  };
  return { state, sent, handle, handlers, scheduler, locate, controller, gesture, listeners, subscribers, onIndexed };
}

const shadows = () => [...document.body.children].map((c) => rootOf(c)).filter((r): r is ShadowRoot => r !== null);
const usagesRoot = () => shadows().find((r) => r.querySelector('[aria-label="Code navigation: usages"]'));
const rowButtons = () => [...(usagesRoot()?.querySelectorAll<HTMLButtonElement>("button[data-row]") ?? [])];
const moreButton = () => usagesRoot()?.querySelector<HTMLButtonElement>("button[data-more]") ?? null;
const indexRoot = () => shadows().find((r) => r.querySelector('[aria-label="Code indexing"]'));
const indexButton = (label: string) =>
  [...(indexRoot()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label);
const indexText = () => indexRoot()?.textContent ?? "";
const escapeKey = (): void => {
  const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  document.dispatchEvent(e);
};
const kinds = (sent: HandleRequest[]) => sent.map((m) => m.kind);

/** A click the browser made for the user: happy-dom cannot make one, so the flag is set on the instance. */
function userClick(el: Element | null | undefined): void {
  const e = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  el?.dispatchEvent(e);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("advanced controller: Find Usages", () => {
  it("claims a trusted Alt-click: preventDefault runs synchronously, then rows are shown", async () => {
    const t = setup();
    const ev = t.gesture();
    expect(ev.preventDefault).toHaveBeenCalledTimes(1); // before any await
    await flush();
    expect(t.sent).toEqual([{ kind: "usages", href: HREF, observed: SHA, path: DECL, line: 7, start: 9, page: 0 }]);
    expect(rowButtons()).toHaveLength(3);
    expect(t.scheduler.armed()).toHaveLength(0); // idle: no timer
  });

  it("negative control: forged or foreign activations are not claimed (no preventDefault, no lookup, no send)", async () => {
    const t = setup();
    const events = [
      t.gesture({ isTrusted: false }),
      t.gesture({ isTrusted: undefined }),
      t.gesture({ button: 1 }),
      t.gesture({ altKey: false, metaKey: true }),
      t.gesture({ altKey: true, shiftKey: true }),
      t.gesture({ altKey: true, ctrlKey: true }),
      t.gesture({ defaultPrevented: true }),
    ];
    await flush();
    for (const e of events) expect(e.preventDefault).not.toHaveBeenCalled();
    expect(t.locate).not.toHaveBeenCalled();
    expect(t.sent).toEqual([]);
    expect(t.scheduler.armed()).toHaveLength(0);
  });

  it("negative control: a reply for another commit or another declaring file shows no rows and no jump", async () => {
    for (const bad of [{ sha: OTHER }, { path: "src/other.ts" }, { page: 1 }]) {
      const t = setup({ usages: () => usagesReply(bad) });
      t.gesture();
      await flush();
      expect(rowButtons()).toHaveLength(0);
      expect(t.handle.navigate).not.toHaveBeenCalled();
      document.body.replaceChildren();
    }
  });

  it("negative control: the page identity changing before the reply is shown asks for the stale chip and shows nothing", async () => {
    const t = setup({
      usages: () => {
        t.state.hint = { sha: OTHER, path: PATH };
        return usagesReply();
      },
    });
    t.gesture();
    await flush();
    expect(rowButtons()).toHaveLength(0);
    expect(t.handle.showStale).toHaveBeenCalled();
  });

  it.each([
    ["not an object", "usages"],
    ["null", null],
    ["no rows array", { ok: true, status: "usages", sha: SHA, path: DECL, state: "usages", total: 1, page: 0 }],
    ["extra key", usagesReply({ extra: 1 })],
    ["rows with state none", usagesReply({ state: "none", total: 0 })],
    ["unknown status", { ok: true, status: "weird" }],
  ])("negative control: malformed reply (%s) shows no rows", async (_n, reply) => {
    const t = setup({ usages: () => reply });
    t.gesture();
    await flush();
    expect(rowButtons()).toHaveLength(0);
    expect(t.handle.navigate).not.toHaveBeenCalled();
  });

  it("a stale reply closes the panel and asks the core for its stale chip; nothing else", async () => {
    const t = setup({ usages: () => ({ ok: false, reason: "stale" }) });
    t.gesture();
    await flush();
    expect(t.handle.showStale).toHaveBeenCalledTimes(1);
    expect(usagesRoot()).toBeUndefined();
    expect(t.handle.navigate).not.toHaveBeenCalled();
  });

  it("negative control: a second gesture while one is pending is swallowed and starts nothing", async () => {
    const t = setup();
    const gate = defer<ChunkOutcome>();
    t.locate.mockImplementationOnce(() => gate.promise);
    const first = t.gesture();
    const second = t.gesture();
    expect(first.preventDefault).toHaveBeenCalled();
    expect(second.preventDefault).toHaveBeenCalled(); // still ours: the page's default action must not run
    expect(t.locate).toHaveBeenCalledTimes(1);
    gate.resolve(ANSWER);
    await flush();
    expect(t.sent).toHaveLength(1);
    expect(rowButtons()).toHaveLength(3);
  });

  it("negative control: destroy mid-flight drops the reply, removes the listener and leaves no timer", async () => {
    const gate = defer<unknown>();
    const t = setup({ usages: () => gate.promise });
    t.gesture();
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([BOUND_MS]); // armed only while the request is in flight
    t.controller?.destroy();
    expect(t.scheduler.armed()).toHaveLength(0);
    expect(t.listeners).toHaveLength(0);
    expect(t.subscribers).toHaveLength(0);
    gate.resolve(usagesReply());
    await flush();
    expect(usagesRoot()).toBeUndefined();
    const late = t.gesture();
    expect(late.preventDefault).not.toHaveBeenCalled();
  });

  it("negative control: a request that never settles becomes unavailable at the 8 s bound and the timer is released", async () => {
    const t = setup({ usages: () => new Promise(() => {}) });
    t.gesture();
    await flush();
    t.scheduler.fire(BOUND_MS);
    await flush();
    expect(rowButtons()).toHaveLength(0);
    expect(usagesRoot()?.textContent ?? "").not.toContain("No usages found");
    expect(t.scheduler.armed()).toHaveLength(0);
  });

  it("negative control: a route change while the reply is pending drops it", async () => {
    const gate = defer<unknown>();
    const t = setup({ usages: () => gate.promise });
    t.gesture();
    await flush();
    t.subscribers[0]?.("another-route");
    gate.resolve(usagesReply());
    await flush();
    expect(usagesRoot()).toBeUndefined();
    expect(t.scheduler.armed()).toHaveLength(0);
  });

  it("pages with Show more: the second request asks page 1 and the list grows", async () => {
    const pages = [
      usagesReply({ total: 25, rows: rowsOf(20) }),
      usagesReply({ total: 25, page: 1, rows: rowsOf(5, 20) }),
    ];
    const t = setup({ usages: () => pages.shift() });
    t.gesture();
    await flush();
    expect(rowButtons()).toHaveLength(20);
    userClick(moreButton());
    await flush();
    expect(t.sent.map((m) => (m as { page: number }).page)).toEqual([0, 1]);
    expect(rowButtons()).toHaveLength(25);
  });

  it("a script's click on Show more requests no page", async () => {
    const t = setup({ usages: () => usagesReply({ total: 25, rows: rowsOf(20) }) });
    t.gesture();
    await flush();
    const before = t.sent.length;
    moreButton()?.click();
    moreButton()?.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    await flush();
    expect(t.sent).toHaveLength(before);
    expect(rowButtons()).toHaveLength(20);
  });

  it("a row jump goes only through handle.navigate with the displayed commit and file as binding", async () => {
    const t = setup();
    t.gesture();
    await flush();
    const sentBefore = t.sent.length;
    userClick(rowButtons()[1]);
    expect(t.handle.navigate).toHaveBeenCalledTimes(1);
    expect(t.handle.navigate).toHaveBeenCalledWith({
      binding: { sha: SHA, path: PATH },
      target: { path: "src/u.ts", line: 2 },
      event: expect.any(Event), // the very event the panel received: the core compares it with the activation it captured
    });
    expect(t.sent).toHaveLength(sentBefore); // the jump sent nothing of its own
    expect(t.handle.showStale).not.toHaveBeenCalled();
  });

  it("negative control: a row jump after the page identity changed is refused and asks for the stale chip", async () => {
    const t = setup();
    t.gesture();
    await flush();
    t.state.hint = { sha: OTHER, path: PATH };
    userClick(rowButtons()[0]);
    expect(t.handle.navigate).not.toHaveBeenCalled();
    expect(t.handle.showStale).toHaveBeenCalledTimes(1);
  });

  it("inScope: a click the host does not scope in is not prevented and starts no lookup; a throwing check claims nothing", async () => {
    const t = setup();
    const throwing = (): boolean => {
      throw new Error("x");
    };
    for (const inScope of [() => false, throwing]) {
      const listeners: ((e: unknown) => void)[] = [];
      const root = {
        body: document.body,
        documentElement: document.documentElement,
        addEventListener: (_: string, f: (e: unknown) => void) => listeners.push(f),
        removeEventListener: () => undefined,
      } as unknown as Document;
      const c = createAdvancedController({
        handle: t.handle,
        root,
        scheduler: t.scheduler,
        getHref: () => HREF,
        locate: t.locate,
        inScope,
      });
      const ev = {
        isTrusted: true,
        button: 0,
        altKey: true,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        defaultPrevented: false,
        clientX: 1,
        clientY: 1,
        target: {},
        preventDefault: vi.fn(),
      };
      for (const l of listeners) l(ev);
      await flush();
      expect(ev.preventDefault).not.toHaveBeenCalled();
      c?.destroy();
    }
    expect(t.locate).not.toHaveBeenCalled();
  });

  it("openUsagesAt opens the usages lookup at a point without any gesture, ignores a bad point and a busy controller, and closePanel closes it", async () => {
    const t = setup();
    t.controller?.openUsagesAt(Number.NaN, 4);
    t.controller?.openUsagesAt(3, Number.POSITIVE_INFINITY);
    await flush();
    expect(t.locate).not.toHaveBeenCalled();
    t.controller?.openUsagesAt(3, 4);
    await flush();
    expect(t.locate).toHaveBeenCalledWith(3, 4);
    expect(usagesRoot()).toBeDefined();
    t.controller?.closePanel();
    expect(usagesRoot()).toBeUndefined();
    t.controller?.destroy();
    t.controller?.openUsagesAt(3, 4);
    await flush();
    expect(t.locate).toHaveBeenCalledTimes(1);
  });

  it("a lookup that settles after the route changed shows, offers and mounts nothing", async () => {
    for (const outcome of [ANSWER, { kind: "unindexed" } as ChunkOutcome]) {
      const t = setup();
      const late = defer<ChunkOutcome>();
      t.locate.mockImplementationOnce(() => late.promise);
      t.gesture();
      await flush();
      t.state.route = { ...ROUTE, key: `${SHA}/other.ts` }; // soft navigation: the hint is unchanged, the route is not
      late.resolve(outcome);
      await flush();
      expect(usagesRoot()).toBeUndefined();
      expect(indexRoot()).toBeUndefined();
      expect(kinds(t.sent)).toEqual([]);
      t.controller?.destroy();
    }
  });

  it("a script's click on Start or Cancel in the indexing view sends nothing and arms nothing", async () => {
    const t = setup();
    t.controller?.offerIndex();
    indexButton("Start indexing")?.click();
    indexButton("Start indexing")?.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    await flush();
    expect(t.sent).toEqual([]);
    expect(t.scheduler.armed()).toHaveLength(0);
    userClick(indexButton("Start indexing"));
    await flush();
    expect(kinds(t.sent)).toEqual(["index"]);
  });

  it("offerIndex mounts the indexing view once, sends nothing and arms no timer until Start", async () => {
    const t = setup();
    t.controller?.offerIndex();
    t.controller?.offerIndex();
    expect(shadows().filter((r) => r.querySelector('[aria-label="Code indexing"]'))).toHaveLength(1);
    expect(t.sent).toEqual([]);
    expect(t.scheduler.armed()).toHaveLength(0);
    t.controller?.destroy();
    t.controller?.offerIndex(); // after destroy: nothing more
    expect(document.body.children).toHaveLength(0);
  });

  it("negative control: a handle of another version makes the controller a no-op", () => {
    const t = setup();
    const before = t.listeners.length;
    const other = createAdvancedController({
      handle: { ...t.handle, v: HANDLE_VERSION + 1 },
      root: document,
      scheduler: t.scheduler,
      getHref: () => HREF,
      locate: t.locate,
    });
    expect(other).toBeNull();
    expect(t.listeners).toHaveLength(before);
    expect(t.scheduler.armed()).toHaveLength(0);
  });
});

describe("advanced controller: indexing", () => {
  async function offered(net: Net = {}) {
    const t = setup(net);
    t.locate.mockImplementationOnce(async () => ({ kind: "unindexed" }));
    t.gesture();
    await flush();
    return t;
  }
  async function running(net: Net = {}) {
    const t = await offered(net);
    userClick(indexButton("Start indexing"));
    await flush();
    return t;
  }

  it("offers 'Index this version' for an unindexed answer and starts only on the click; no timer before a job", async () => {
    const t = await offered();
    expect(t.sent).toEqual([]);
    expect(t.scheduler.armed()).toHaveLength(0);
    userClick(indexButton("Start indexing"));
    await flush();
    expect(t.sent).toEqual([{ kind: "index", href: HREF, observed: SHA }]);
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([POLL_MS]); // armed only while a job is shown
  });

  it("polls every 500 ms while running and releases every timer when the job completes", async () => {
    const replies = [
      job({ phase: "indexing", unit: "files", done: 1, total: 4 }),
      job({ phase: "complete", unit: "none" }),
    ];
    const t = await running({ indexStatus: () => replies.shift() });
    t.scheduler.fire(POLL_MS);
    await flush();
    expect(indexText()).toContain("25%"); // real counts only: 1 of 4
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([POLL_MS]);
    t.scheduler.fire(POLL_MS);
    await flush();
    expect(t.scheduler.armed()).toHaveLength(0);
    expect(kinds(t.sent)).toEqual(["index", "indexStatus", "indexStatus"]);
  });

  it("negative control: unavailable polls with a held job stop after the cap and show unavailable", async () => {
    const t = await running({ indexStatus: () => ({ ok: false, reason: "bad-href" }) });
    for (let i = 0; i < MAX_FAILED_POLLS; i++) {
      t.scheduler.fire(POLL_MS);
      await flush();
    }
    expect(kinds(t.sent).filter((k) => k === "indexStatus")).toHaveLength(MAX_FAILED_POLLS);
    expect(t.scheduler.armed()).toHaveLength(0);
    expect(indexText()).toContain("isn't available");
    // the held job is still reachable: destroy sends the best-effort cancel
    t.controller?.destroy();
    expect(kinds(t.sent)[t.sent.length - 1]).toBe("indexCancel");
  });

  it("negative control: a poll that never settles counts as failed at the 8 s bound", async () => {
    const t = await running({ indexStatus: () => new Promise(() => {}) });
    t.scheduler.fire(POLL_MS);
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([BOUND_MS]);
    t.scheduler.fire(BOUND_MS);
    await flush();
    expect(indexText()).toContain("isn't available");
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([POLL_MS]); // under the cap: polling continues
  });

  it("Cancel acks within the expectation: the job is cancelled and no timer remains", async () => {
    const t = await running({ indexCancel: () => ({ ok: true, status: "cancel", jobId: J1, outcome: "acked" }) });
    userClick(indexButton("Cancel"));
    await flush();
    expect(kinds(t.sent)).toEqual(["index", "indexCancel"]);
    expect(indexText()).toContain("cancelled");
    expect(t.scheduler.armed()).toHaveLength(0);
  });

  it("negative control: no cancel ack within 250 ms is reported, and the 8 s bound then gives up and releases", async () => {
    const t = await running({ indexCancel: () => new Promise(() => {}) });
    userClick(indexButton("Cancel"));
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([ACK_MS]);
    t.scheduler.fire(ACK_MS);
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([BOUND_MS - ACK_MS]);
    t.scheduler.fire(BOUND_MS - ACK_MS);
    await flush();
    expect(t.scheduler.armed()).toHaveLength(0);
    expect(indexText()).toContain("isn't available");
    expect(kinds(t.sent).filter((k) => k === "indexCancel")).toHaveLength(1); // never a second one while one is in flight
  });

  it("CIB-88: a cancel the worker answers late says 'still cancelling', never 'not confirmed', and ends cancelled", async () => {
    // Live github.com: the offscreen indexer is synchronous, so the worker's 250 ms ack bound passes ("ack-timeout") although the job
    // does stop a moment later. The user must not be told the cancel failed.
    let state = "running";
    const t = await running({
      indexCancel: () => {
        state = "cancelled";
        return { ok: true, status: "cancel", jobId: J1, outcome: "ack-timeout" };
      },
      indexStatus: () =>
        state === "cancelled"
          ? job({ phase: "cancelled", unit: "none" })
          : job({ phase: "indexing", unit: "files", done: 1, total: 4 }),
    });
    userClick(indexButton("Cancel"));
    await flush();
    expect(indexText()).toContain("Still cancelling");
    expect(indexText()).not.toContain("not confirmed");
    expect(indexButton("Cancel")?.hidden).toBe(false); // it can be asked again
    t.scheduler.fire(POLL_MS);
    await flush();
    expect(indexText()).toContain("Indexing was cancelled.");
    expect(indexText()).not.toContain("not confirmed");
    expect(t.scheduler.armed()).toHaveLength(0);
  });

  it("CIB-88: after Cancelled, and after the 8 s give-up, 'Try again' starts a second job", async () => {
    const t = await running({ indexCancel: () => ({ ok: true, status: "cancel", jobId: J1, outcome: "acked" }) });
    userClick(indexButton("Cancel"));
    await flush();
    expect(indexText()).toContain("cancelled");
    userClick(indexButton("Try again"));
    await flush();
    expect(kinds(t.sent).filter((k) => k === "index")).toHaveLength(2);
    t.handlers.indexCancel = () => new Promise(() => {});
    userClick(indexButton("Cancel"));
    await flush();
    t.scheduler.fire(ACK_MS);
    await flush();
    t.scheduler.fire(BOUND_MS - ACK_MS);
    await flush();
    expect(indexText()).toContain("isn't available");
    userClick(indexButton("Try again"));
    await flush();
    expect(kinds(t.sent).filter((k) => k === "index")).toHaveLength(3);
  });

  it("negative control: a start that never answers is bounded at 8 s and can be started again", async () => {
    const t = await offered({ index: () => new Promise(() => {}) });
    userClick(indexButton("Start indexing"));
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([BOUND_MS]);
    t.scheduler.fire(BOUND_MS);
    await flush();
    expect(t.scheduler.armed()).toHaveLength(0);
    expect(indexText()).toContain("isn't available");
  });

  it("negative control: destroy while a job runs cancels it, removes the view and leaves no timer", async () => {
    const t = await running();
    t.controller?.destroy();
    expect(t.scheduler.armed()).toHaveLength(0);
    expect(indexRoot()).toBeUndefined();
    expect(kinds(t.sent)[t.sent.length - 1]).toBe("indexCancel");
    await flush();
    expect(t.scheduler.armed()).toHaveLength(0);
  });

  it("timer count never exceeds two (one poll timer plus one usages bound) and none is armed idle", async () => {
    const gate = defer<ChunkOutcome>();
    const t = await running();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([POLL_MS]);
    t.locate.mockImplementationOnce(() => gate.promise);
    t.gesture();
    await flush();
    expect(
      t.scheduler
        .armed()
        .map((x) => x.ms)
        .sort(),
    ).toEqual([POLL_MS, BOUND_MS].sort());
    gate.resolve(ANSWER); // a running job outranks the result: the panel is not mounted and the usages bound is released
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([POLL_MS]);
    t.controller?.destroy();
    expect(t.scheduler.armed()).toHaveLength(0);
    expect(t.scheduler.maxArmed).toBeLessThanOrEqual(2);
  });
});

describe("advanced controller: stage interleavings", () => {
  const ack = () => ({ ok: true, status: "cancel", jobId: J1, outcome: "acked" });
  async function running(net: Net = {}) {
    const t = setup(net);
    t.locate.mockImplementationOnce(async () => ({ kind: "unindexed" }));
    t.gesture();
    await flush();
    userClick(indexButton("Start indexing"));
    await flush();
    return t;
  }

  it("negative control: cancel while a poll is in flight keeps its own ack and bound timers when the poll settles", async () => {
    const poll = defer<unknown>();
    const t = await running({ indexStatus: () => poll.promise, indexCancel: () => new Promise(() => {}) });
    t.scheduler.fire(POLL_MS);
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([BOUND_MS]);
    userClick(indexButton("Cancel"));
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([ACK_MS]);
    poll.resolve(job({ phase: "indexing", unit: "files", done: 1, total: 4 }));
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([ACK_MS]); // the late poll cleared nothing and armed nothing
    t.scheduler.fire(ACK_MS);
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([BOUND_MS - ACK_MS]);
    t.scheduler.fire(BOUND_MS - ACK_MS);
    await flush();
    expect(t.scheduler.armed()).toHaveLength(0);
    expect(indexText()).toContain("isn't available");
  });

  it("negative control: a poll reporting the job over while a cancel is in flight does not clear the cancel's timers", async () => {
    const poll = defer<unknown>();
    const cancelReply = defer<unknown>();
    const t = await running({ indexStatus: () => poll.promise, indexCancel: () => cancelReply.promise });
    t.scheduler.fire(POLL_MS);
    await flush();
    userClick(indexButton("Cancel"));
    await flush();
    poll.resolve(job({ phase: "complete", unit: "none" }));
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([ACK_MS]);
    cancelReply.resolve(ack());
    await flush();
    expect(t.scheduler.armed()).toHaveLength(0);
  });

  it("negative control: Start during a poll or while running is ignored and takes no timer over", async () => {
    const poll = defer<unknown>();
    const t = await running({ indexStatus: () => poll.promise });
    t.scheduler.fire(POLL_MS);
    await flush();
    userClick(indexButton("Start indexing"));
    await flush();
    expect(kinds(t.sent)).toEqual(["index", "indexStatus"]);
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([BOUND_MS]);
    poll.resolve(job({ phase: "indexing", unit: "files", done: 1, total: 4 }));
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([POLL_MS]);
  });

  it("negative control: a double Start click sends one index request", async () => {
    const gate = defer<unknown>();
    const t = setup({ index: () => gate.promise });
    t.locate.mockImplementationOnce(async () => ({ kind: "unindexed" }));
    t.gesture();
    await flush();
    userClick(indexButton("Start indexing"));
    userClick(indexButton("Start indexing"));
    await flush();
    expect(kinds(t.sent)).toEqual(["index"]);
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([BOUND_MS]);
    gate.resolve(started);
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([POLL_MS]);
  });

  it("cancel while starting keeps the start's bound, then cancels the job when the start answers", async () => {
    const gate = defer<unknown>();
    const t = setup({ index: () => gate.promise, indexCancel: ack });
    t.locate.mockImplementationOnce(async () => ({ kind: "unindexed" }));
    t.gesture();
    await flush();
    userClick(indexButton("Start indexing"));
    await flush();
    userClick(indexButton("Cancel"));
    await flush();
    expect(t.scheduler.armed().map((x) => x.ms)).toEqual([BOUND_MS]);
    gate.resolve(started);
    await flush();
    expect(kinds(t.sent)).toEqual(["index", "indexCancel"]);
    expect(indexText()).toContain("cancelled");
    expect(t.scheduler.armed()).toHaveLength(0);
  });

  it("negative control: a throwing core during Start is contained: unavailable, no unhandled rejection, no timer", async () => {
    const t = setup();
    t.locate.mockImplementationOnce(async () => ({ kind: "unindexed" }));
    t.gesture();
    await flush();
    Object.defineProperty(t.state, "hint", {
      get() {
        throw new Error("core gone");
      },
    });
    userClick(indexButton("Start indexing"));
    await flush();
    expect(indexText()).toContain("isn't available");
    expect(t.scheduler.armed()).toHaveLength(0);
    expect(kinds(t.sent)).toEqual([]);
  });

  it("negative control: Show more after the page identity changed sends nothing and asks for the stale chip", async () => {
    const t = setup({ usages: () => usagesReply({ total: 25, rows: rowsOf(20) }) });
    t.gesture();
    await flush();
    expect(rowButtons()).toHaveLength(20);
    t.state.hint = { sha: OTHER, path: PATH };
    userClick(moreButton());
    await flush();
    expect(t.sent).toHaveLength(1);
    expect(t.handle.showStale).toHaveBeenCalledTimes(1);
    expect(usagesRoot()).toBeUndefined();
    expect(t.scheduler.armed()).toHaveLength(0);
  });
});

describe("advanced controller: one message surface at a time (CIB-88)", () => {
  const offer = { kind: "unindexed" as const, text: "t", offer: { label: "Index this version", run: () => undefined } };

  it("an indexing offer replaces a result notice, and a stale chip keeps the offer from showing at all", () => {
    const t = setup();
    showNotice(document.body, { kind: "no-definition", text: "No definition found." });
    t.controller?.offerIndex();
    expect(document.body.children).toHaveLength(1);
    expect(indexRoot()).toBeDefined();
    t.controller?.destroy();
    createStaleChip({ parent: document.body, onRefresh: () => undefined });
    const u = setup();
    u.controller?.offerIndex();
    expect(indexRoot()).toBeUndefined();
    expect(document.body.children).toHaveLength(1);
  });

  it("while a job runs an unindexed notice is dropped, and the usages panel waits until the job is over", async () => {
    const t = setup({ indexStatus: () => job({ phase: "indexing", unit: "files", done: 1, total: 4 }) });
    t.locate.mockImplementationOnce(async () => ({ kind: "unindexed" }));
    t.gesture();
    await flush();
    userClick(indexButton("Start indexing"));
    await flush();
    showNotice(document.body, offer);
    expect(document.body.children).toHaveLength(1);
    t.gesture(); // an answer arrives while indexing runs: a result must not push the progress away
    await flush();
    expect(usagesRoot()).toBeUndefined();
    expect(indexText()).toContain("Indexing");
    expect(t.sent.filter((m) => m.kind === "usages")).toEqual([]);
    t.handlers.indexStatus = () => job({ phase: "complete", unit: "none" });
    t.scheduler.fire(POLL_MS);
    await flush();
    expect(indexText()).toContain("Indexing complete");
    t.gesture();
    await flush();
    expect(usagesRoot()).toBeDefined();
    expect(indexRoot()).toBeUndefined(); // one message at a time: the result replaced the finished job
  });

  it("a stale chip evicts a running job and the job is cancelled, not left running unseen", async () => {
    const t = setup();
    t.locate.mockImplementationOnce(async () => ({ kind: "unindexed" }));
    t.gesture();
    await flush();
    userClick(indexButton("Start indexing"));
    await flush();
    createStaleChip({ parent: document.body, onRefresh: () => undefined });
    await flush();
    expect(indexRoot()).toBeUndefined();
    expect(kinds(t.sent)).toContain("indexCancel");
    expect(t.scheduler.armed()).toHaveLength(0);
  });

  it("a stale chip does not lock results out: the user's next Alt-click clears it and opens the panel (hosted row-click flow)", async () => {
    const t = setup();
    createStaleChip({ parent: document.body, onRefresh: () => undefined });
    expect(document.body.children).toHaveLength(1);
    t.gesture();
    await flush();
    expect(usagesRoot()).toBeDefined();
    expect(document.body.children).toHaveLength(1); // the panel replaced the chip
  });

  it("a stale chip stays for a click this controller does not claim", async () => {
    const t = setup();
    createStaleChip({ parent: document.body, onRefresh: () => undefined });
    t.gesture({ altKey: false });
    await flush();
    expect(usagesRoot()).toBeUndefined();
    expect(document.body.children).toHaveLength(1);
  });
});

describe("advanced controller: after the index is done (CIB-99)", () => {
  async function finished(phase: "complete" | "partial" | "cancelled" | "failed") {
    const t = setup({ indexStatus: () => job({ phase, unit: "none" }) });
    t.locate.mockImplementationOnce(async () => ({ kind: "unindexed" }));
    t.gesture();
    await flush();
    userClick(indexButton("Start indexing"));
    await flush();
    t.scheduler.fire(POLL_MS);
    await flush();
    return t;
  }

  it.each(["complete", "partial"] as const)(
    "a %s job tells the core once, so the held 'not indexed' answer is replaced",
    async (phase) => {
      const t = await finished(phase);
      expect(t.onIndexed).toHaveBeenCalledTimes(1);
      expect(t.scheduler.armed()).toHaveLength(0);
    },
  );

  it.each(["cancelled", "failed"] as const)(
    "negative control: a %s job leaves the held answer alone",
    async (phase) => {
      const t = await finished(phase);
      expect(t.onIndexed).not.toHaveBeenCalled();
    },
  );

  it("a partial result offers no second 'Index this version' (A9) but can be dismissed", async () => {
    const t = await finished("partial");
    const shown = [...(indexRoot()?.querySelectorAll("button") ?? [])].filter((b) => !b.hidden);
    expect(shown.map((b) => b.textContent)).toEqual(["Dismiss"]);
    userClick(indexButton("Dismiss"));
    expect(indexRoot()).toBeUndefined();
    expect(document.body.children).toHaveLength(0);
    expect(kinds(t.sent)).toEqual(["index", "indexStatus"]); // nothing to cancel: the job is over
  });

  it("Escape dismisses a cancelled view and the offer can be mounted again", async () => {
    const t = await finished("cancelled");
    expect(indexButton("Try again")).toBeDefined();
    escapeKey();
    expect(indexRoot()).toBeUndefined();
    t.controller?.offerIndex();
    expect(indexRoot()).toBeDefined();
  });

  it("negative control: Escape and Dismiss do not touch a running job", async () => {
    const t = setup({ indexStatus: () => job({ phase: "indexing", unit: "files", done: 1, total: 4 }) });
    t.locate.mockImplementationOnce(async () => ({ kind: "unindexed" }));
    t.gesture();
    await flush();
    userClick(indexButton("Start indexing"));
    await flush();
    escapeKey();
    expect(indexRoot()).toBeDefined();
    expect(kinds(t.sent)).not.toContain("indexCancel");
  });

  it("the next result replaces the finished view (it never holds the slot against a result)", async () => {
    const t = await finished("partial");
    t.gesture();
    await flush();
    expect(usagesRoot()).toBeDefined();
    expect(indexRoot()).toBeUndefined();
  });
});

describe("advanced controller: touch action menu (ADR-0019 S1)", () => {
  const menuRoot = () => shadows().find((r) => r.querySelector('[aria-label="Code navigation: actions"]'));
  const menuButtons = () => [...(menuRoot()?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
  const labelled = (t: string) => menuButtons().find((b) => b.textContent?.startsWith(t));
  /** The user's own press on a button: a trusted pointerdown on it, then the trusted click it makes. */
  function press(el: Element | undefined): MouseEvent {
    const down = new Event("pointerdown", { bubbles: true, composed: true });
    Object.defineProperty(down, "isTrusted", { value: true });
    el?.dispatchEvent(down);
    const e = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, detail: 1 });
    Object.defineProperty(e, "isTrusted", { value: true });
    el?.dispatchEvent(e);
    return e;
  }

  it("mounts the loading menu before the lookup answers, then offers both actions; nothing is sent yet", async () => {
    const t = setup();
    const late = defer<ChunkOutcome>();
    t.locate.mockImplementationOnce(() => late.promise);
    t.controller?.openMenuAt(3, 4);
    expect(menuButtons().map((b) => b.textContent)).toEqual(["Close"]);
    late.resolve(ANSWER);
    await flush();
    expect(menuButtons().map((b) => b.textContent)).toEqual([`Go to definition ${DECL}:7`, "Find usages", "Close"]);
    expect(t.sent).toEqual([]);
    expect(t.scheduler.armed()).toHaveLength(0);
  });

  it("a partial-index answer is labelled", async () => {
    const t = setup();
    t.locate.mockResolvedValueOnce({ ...ANSWER, partial: true } as ChunkOutcome);
    t.controller?.openMenuAt(3, 4);
    await flush();
    expect(labelled("Partial index:")).toBeDefined();
  });

  it("Go to definition names the very press event, the displayed commit and the target; the press is the only trigger", async () => {
    const t = setup();
    t.controller?.openMenuAt(3, 4);
    await flush();
    expect(t.handle.navigate).not.toHaveBeenCalled();
    const e = press(labelled("Go to definition"));
    expect(t.handle.navigate).toHaveBeenCalledTimes(1);
    expect(t.handle.navigate).toHaveBeenCalledWith({
      binding: { sha: SHA, path: PATH },
      target: { path: DECL, line: 7 },
      event: e,
    });
  });

  it("wrong commit: the page changing after the tap refuses the press with the stale chip", async () => {
    const t = setup();
    t.controller?.openMenuAt(3, 4);
    await flush();
    t.state.hint = { sha: OTHER, path: PATH };
    press(labelled("Go to definition"));
    expect(t.handle.navigate).not.toHaveBeenCalled();
    expect(t.handle.showStale).toHaveBeenCalledTimes(1);
  });

  it("wrong commit: a reply whose identity is another commit or file shows no menu and no actions", async () => {
    for (const identity of [
      { sha: OTHER, path: PATH },
      { sha: SHA, path: "src/else.ts" },
    ]) {
      const t = setup();
      t.locate.mockResolvedValueOnce({ ...ANSWER, identity } as ChunkOutcome);
      t.controller?.openMenuAt(3, 4);
      await flush();
      expect(menuRoot()).toBeUndefined();
      expect(t.handle.showStale).toHaveBeenCalledTimes(1);
      expect(t.handle.navigate).not.toHaveBeenCalled();
    }
  });

  it("the page changing between the tap and the answer shows the stale chip, never the actions", async () => {
    const t = setup();
    const late = defer<ChunkOutcome>();
    t.locate.mockImplementationOnce(() => late.promise);
    t.controller?.openMenuAt(3, 4);
    t.state.hint = { sha: OTHER, path: PATH };
    late.resolve(ANSWER);
    await flush();
    expect(menuRoot()).toBeUndefined();
    expect(t.handle.showStale).toHaveBeenCalledTimes(1);
  });

  it("a route change closes the menu, and one during loading leaves nothing mounted when the lookup settles", async () => {
    const t = setup();
    t.controller?.openMenuAt(3, 4);
    await flush();
    t.subscribers[0]?.("other/route");
    expect(menuRoot()).toBeUndefined();
    const late = defer<ChunkOutcome>();
    t.locate.mockImplementationOnce(() => late.promise);
    t.controller?.openMenuAt(3, 4);
    expect(menuRoot()).toBeDefined();
    t.subscribers[0]?.("third/route");
    late.resolve(ANSWER);
    await flush();
    expect(menuRoot()).toBeUndefined();
  });

  it("closing the loading menu leaves it closed when the answer arrives", async () => {
    const t = setup();
    const late = defer<ChunkOutcome>();
    t.locate.mockImplementationOnce(() => late.promise);
    t.controller?.openMenuAt(3, 4);
    press(labelled("Close"));
    expect(menuRoot()).toBeUndefined();
    late.resolve(ANSWER);
    await flush();
    expect(menuRoot()).toBeUndefined();
  });

  it("outcomes with no action remove the loading menu quietly; unindexed offers indexing; stale shows the chip", async () => {
    for (const outcome of [
      { kind: "no-token" },
      { kind: "no-symbol" },
      { kind: "external" },
      { kind: "unavailable" },
      { ...ANSWER, target: null },
    ] as ChunkOutcome[]) {
      const t = setup();
      t.locate.mockResolvedValueOnce(outcome);
      t.controller?.openMenuAt(3, 4);
      expect(menuRoot()).toBeDefined();
      await flush();
      expect(menuRoot()).toBeUndefined();
      expect(t.handle.showStale).not.toHaveBeenCalled();
      expect(t.sent).toEqual([]);
    }
    const u = setup();
    u.locate.mockResolvedValueOnce({ kind: "unindexed" });
    u.controller?.openMenuAt(3, 4);
    await flush();
    expect(menuRoot()).toBeUndefined();
    expect(indexRoot()).toBeDefined();
    const s = setup();
    s.locate.mockResolvedValueOnce({ kind: "stale" });
    s.controller?.openMenuAt(3, 4);
    await flush();
    expect(menuRoot()).toBeUndefined();
    expect(s.handle.showStale).toHaveBeenCalledTimes(1);
  });

  it("Find usages sends one usages request for the resolved declaration and shows the rows in the same panel", async () => {
    const t = setup();
    t.controller?.openMenuAt(3, 4);
    await flush();
    press(labelled("Find usages"));
    await flush();
    expect(t.sent).toEqual([{ kind: "usages", href: HREF, observed: SHA, path: DECL, line: 7, start: 9, page: 0 }]);
    expect(rowButtons()).toHaveLength(3);
  });

  it("a second tap while a lookup is pending starts nothing", async () => {
    const t = setup();
    const late = defer<ChunkOutcome>();
    t.locate.mockImplementationOnce(() => late.promise);
    t.controller?.openMenuAt(3, 4);
    t.controller?.openMenuAt(5, 6);
    expect(t.locate).toHaveBeenCalledTimes(1);
    late.resolve(ANSWER);
    await flush();
  });
});
