// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadFixture, textNodeWith } from "../../tests/github-fixtures";
import { REPLY_SHA, sampleShard } from "../../tests/shard-fixtures";
import { createAnalysis } from "../analyzer/swAnalysis";
import { encodeShard } from "../defShard";
import type { ApiResult, GithubApi } from "../refResolver";
import type { LoadOutcome } from "../snapshotLoader";
import { openShardStore } from "../store/shardStore";
import { createCallBudget } from "../sw/callBudget";
import { handleIndexMessage, type IndexDeps } from "../sw/indexJobs";
import { createIndexJobs } from "../sw/indexRegistry";
import { createRefMemo } from "../sw/refMemo";
import { createRouteBound } from "../sw/routeBound";
import { handleShardQuery } from "../sw/shardQuery";
import { createTipCoalescer } from "../sw/tipReads";
import { BOOTED, bootChunk } from "./boot";

// INTEGRATION (happy-dom + the real service-worker handlers + fake-indexeddb), CIB-219 CB02-T02: after an index finishes, the NEXT lookup
// asks the worker again instead of keeping the first "unindexed" answer. NOT exercised: the real extension channel, a real browser, the
// offscreen analyzer (a fake client returns a fixed verdict) and the download (a fixed file map).

const A = "https://github.com/o/r/blob/main/a.py";
const ID = "ext-id";
const PY_FILES = new Map([["a.py", Uint8Array.of(1)]]);
const LOADED = { ok: true, files: PY_FILES, coverage: { complete: true } } as unknown as LoadOutcome;

const settle = async () => {
  for (let i = 0; i < 24; i++) await Promise.resolve();
};
const click = (target: Element, init: MouseEventInit = {}): MouseEvent => {
  const e = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true, ...init });
  Object.defineProperty(e, "isTrusted", { value: true });
  target.dispatchEvent(e);
  return e;
};
/** A button by its text in any open shadow root under the body (the notice and the indexing view live there). */
const buttonNamed = (text: string): HTMLButtonElement | undefined => {
  for (const host of Array.from(document.body.children))
    for (const b of Array.from(host.shadowRoot?.querySelectorAll("button") ?? []))
      if (b.textContent?.trim() === text) return b as HTMLButtonElement;
  return undefined;
};

const shadowText = (): string =>
  Array.from(document.body.children)
    .map((c) => c.shadowRoot?.textContent ?? "")
    .join(" ");

function backend(factory: IDBFactory) {
  const api: GithubApi = {
    repoId: async () => ({ ok: true, value: 42 }) as ApiResult<number>,
    isCommit: async () => ({ ok: true, value: false }) as ApiResult<boolean>,
    matchingHeads: async () => ({ ok: true, value: { heads: [{ name: "main", sha: REPLY_SHA }], complete: true } }),
    matchingTags: async () => ({ ok: true, value: { heads: [], complete: true } }),
    pin: () => undefined,
  } as unknown as GithubApi;
  let n = 0;
  const verdict = {
    status: "complete",
    shards: [{ path: "a.py", bytes: encodeShard(sampleShard()) }],
    coverage: { indexed: 1, skipped: 0 },
  };
  const openStore = () => openShardStore({ factory });
  const deps: IndexDeps & { pythonEnabled: boolean } = {
    createApi: () => api,
    openStore,
    runtimeId: ID,
    bound: createRouteBound(),
    refMemo: createRefMemo(),
    tips: createTipCoalescer(),
    budget: createCallBudget({
      maxCallsPerTab: 100_000,
      maxCallsPerWindow: 100_000,
      maxCallsPerHour: 100_000,
      now: () => 0,
    }),
    load: async () => LOADED,
    analyze: createAnalysis({
      client: () => ({ analyze: async () => verdict, cancel: async () => "acked", dispose: () => undefined }) as never,
      openStore: openStore as never,
    }),
    jobs: createIndexJobs({
      newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
      schedule: () => () => undefined,
    }),
    pythonEnabled: true,
  };
  const sender = { id: ID, url: A, frameId: 0, tab: { id: 1 } };
  const shardMessages: unknown[] = [];
  const send = vi.fn(async (m: { kind: string }) => {
    if (m.kind === "shard") {
      shardMessages.push(m);
      return handleShardQuery(deps, m, sender as never);
    }
    return handleIndexMessage(deps, m, sender as never);
  });
  return { send, shardMessages };
}

function page(send: (m: never) => Promise<unknown>) {
  const url = new URL(A);
  const assign = vi.fn();
  vi.stubGlobal("location", { href: A, pathname: url.pathname, assign, reload: vi.fn() });
  vi.stubGlobal("navigator", { platform: "Linux", userActivation: { isActive: true } });
  vi.stubGlobal("chrome", { runtime: { sendMessage: send, id: ID } });
  const d = loadFixture("blob-python.html");
  const s = document.createElement("script");
  s.setAttribute("type", "application/json");
  s.setAttribute("data-target", "react-app.embeddedData");
  s.textContent = JSON.stringify({
    payload: { codeViewLayoutRoute: { path: "a.py", refInfo: { currentOid: REPLY_SHA, name: "main" } } },
  });
  document.head.appendChild(s);
  const node = textNodeWith(d.querySelector("#LC2") as Element, "total");
  Object.defineProperty(document, "caretPositionFromPoint", {
    value: () => ({ offsetNode: node, offset: 1 }),
    configurable: true,
  });
  Object.defineProperty(window, "navigation", {
    value: { addEventListener: () => undefined, removeEventListener: () => undefined },
    configurable: true,
  });
  return { assign, token: node.parentElement as Element };
}

const installed: [string, EventListenerOrEventListenerObject, boolean | undefined][] = [];
beforeEach(() => {
  document.head.replaceChildren();
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation(((type: string, l: EventListener, c?: boolean) => {
    installed.push([type, l, c]);
    add(type, l, c);
  }) as typeof document.addEventListener);
});
afterEach(() => {
  for (const [type, l, c] of installed.splice(0)) document.removeEventListener(type, l, c);
  Reflect.deleteProperty(document, BOOTED);
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "navigation");
  Reflect.deleteProperty(document, "caretPositionFromPoint");
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("after an index completes, the next click asks the worker again (CB02-T02)", () => {
  it("unindexed, then Index this version and Start indexing, then the same click navigates to the verified commit", {
    timeout: 30_000,
  }, async () => {
    const be = backend(new IDBFactory());
    const w = page(be.send as never);
    bootChunk();
    await settle();
    expect(be.shardMessages).toHaveLength(1);
    click(w.token); // the first answer is unindexed: a notice with the offer
    await vi.waitFor(() => expect(buttonNamed("Index this version")).toBeDefined(), { timeout: 8000 });
    expect(w.assign).not.toHaveBeenCalled();
    click(buttonNamed("Index this version") as Element, { ctrlKey: false });
    await vi.waitFor(() => expect(buttonNamed("Start indexing")).toBeDefined(), { timeout: 8000 });
    click(buttonNamed("Start indexing") as Element, { ctrlKey: false });
    await vi.waitFor(() => expect(shadowText()).toContain("Indexing complete"), { timeout: 15_000 });
    click(w.token);
    await vi.waitFor(() => expect(w.assign).toHaveBeenCalledTimes(1), { timeout: 8000 });
    expect(be.shardMessages).toHaveLength(2); // the second click asked the worker again
    expect(w.assign).toHaveBeenCalledWith(`/o/r/blob/${REPLY_SHA}/b.py#L7`);
  });

  it("without any index action, repeated clicks on an unindexed page still ask the worker once", async () => {
    const be = backend(new IDBFactory());
    const w = page(be.send as never);
    bootChunk();
    await settle();
    click(w.token);
    await vi.waitFor(() => expect(buttonNamed("Index this version")).toBeDefined(), { timeout: 8000 });
    click(w.token);
    await new Promise((r) => setTimeout(r, 300));
    expect(be.shardMessages).toHaveLength(1);
    expect(w.assign).not.toHaveBeenCalled();
  });
});
