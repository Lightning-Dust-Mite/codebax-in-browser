// MEASUREMENT ONLY (CIB-25 draft, never merged): composes the definition path with injected inert stubs. No real extension or
// navigation call is made here: the send is a rejecting stub, the navigation sink and refresh are no-ops.

import { parseGithubUrl } from "../route";
import { bootChunk } from "./boot";
import type { Chunk, ChunkOutcome } from "./chunk";
import { createDefinitionController, type DefinitionController } from "./definitionController";
import { type CoreHandle, HANDLE_VERSION, type HandleRequest, type HandleRoute } from "./handle";
import { commit, mint, type RouteView } from "./navigate";
import { type PageHint, readPageHint } from "./pageHint";
import { createSession, type Session } from "./session";
import { createStaleChip } from "./staleChip";

export type CoreOptions = {
  /** Host action for "Index this version": loads the advanced part. */
  onAdvanced: () => void;
};

export type Core = {
  chunk: Chunk;
  controller: DefinitionController;
  session: Session;
  handle: CoreHandle & { locate(x: number, y: number): Promise<ChunkOutcome> };
};

const NOOP_HANDLE = { destroy() {} };
const UNTRUSTED = Object.freeze({
  isTrusted: false,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  defaultPrevented: false,
});

export function composeCore(doc: Document, opts: CoreOptions): Core {
  const chunk = bootChunk();
  const readHint = (): PageHint | null => readPageHint(doc, doc.URL);
  const readRoute = (): HandleRoute | null => {
    const r = parseGithubUrl(doc.URL);
    if (r === null) return null;
    const base = { owner: r.owner, repo: r.repo, key: `${r.owner}/${r.repo}/${r.refAndPath}` };
    return r.sha === undefined ? base : { ...base, sha: r.sha };
  };
  const stubSend = (_m: HandleRequest): Promise<unknown> => Promise.reject(new Error("stub"));
  const listeners = new Set<(routeKey: string) => void>();
  const session = createSession({
    route: readRoute()?.key ?? "",
    panel: { render() {}, close() {}, focusRegion() {} },
    client: { readHint, usages: () => Promise.resolve({ status: "unavailable" }) },
  });
  const sink = (_url: string): void => {};
  const showStale = (onRefresh: () => void) => createStaleChip({ parent: doc.body, onRefresh });
  const isMac = doc.defaultView?.navigator.platform.startsWith("Mac") === true;
  const asRoute = (): RouteView | null => readRoute();
  const controller = createDefinitionController({
    lookupAt: (x, y) => chunk.lookupAt(x, y),
    readHint,
    readRoute: asRoute,
    isMac,
    mint,
    commit,
    navigate: sink,
    scrollToLine: () => {},
    refresh: () => {},
    showStale,
    notify: () => NOOP_HANDLE,
    session,
    onAdvanced: opts.onAdvanced,
    isActive: () => doc.defaultView?.navigator.userActivation?.isActive === true,
  });
  const handle = {
    v: HANDLE_VERSION,
    send: stubSend,
    readHint,
    readRoute,
    session: {
      subscribe(l: (routeKey: string) => void) {
        listeners.add(l);
        return () => {
          listeners.delete(l);
        };
      },
    },
    navigate(r: { binding: { sha: string; path: string }; target: { path: string; line: number } }): boolean {
      const nav = mint(
        { event: UNTRUSTED, binding: r.binding, target: r.target },
        { readHint, readRoute: asRoute, isMac },
      );
      if (nav === null) return false;
      if (nav.kind === "same-file") return true;
      return commit(nav, { readHint, readRoute: asRoute, sink });
    },
    showStale() {
      showStale(() => {});
    },
    locate: (x: number, y: number) => chunk.lookupAt(x, y),
  } as const;
  return { chunk, controller, session, handle: handle as Core["handle"] };
}

export function listenClicks(doc: Document, controller: DefinitionController): void {
  doc.addEventListener(
    "click",
    (e) => {
      void controller.onClick(e);
    },
    true,
  );
}
