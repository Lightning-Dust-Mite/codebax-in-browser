import { vi } from "vitest";
import {
  type ClickEvent,
  createDefinitionController,
  type DefinitionControllerDeps,
  type Handle,
  type IdentifiedOutcome,
  type Notice,
} from "../src/lazy/definitionController";
import { commit, mint, type RouteView } from "../src/lazy/navigate";
import type { PageHint } from "../src/lazy/pageHint";

export const SHA = "a".repeat(40);
export const SHA2 = "b".repeat(40);
export const PATH = "src/a.ts";
export const URL_B = `/o/r/blob/${SHA}/src/b.ts#L7`;

/** A trusted Cmd-click (mac) whose preventDefault really flips `defaultPrevented`, like a DOM event. */
export class FakeClick implements ClickEvent {
  isTrusted = true;
  button = 0;
  metaKey = true;
  ctrlKey = false;
  altKey = false;
  shiftKey = false;
  defaultPrevented = false;
  clientX = 10;
  clientY = 20;
  preventDefault = vi.fn(() => {
    this.defaultPrevented = true;
  });
  constructor(
    over: Partial<
      Record<"isTrusted" | "button" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented", unknown>
    > = {},
  ) {
    Object.assign(this, over);
  }
}

export function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export const answer = (
  target: { path: string; line: number } | null,
  identity: unknown = { sha: SHA, path: PATH },
): IdentifiedOutcome => ({
  kind: "answer",
  token: { line: 3, start: 4, end: 7, text: "foo" },
  target: target === null ? null : { ...target, start: 0 },
  identity,
});

export type World = {
  hint: PageHint | null;
  route: RouteView | null;
  active: boolean;
  navigated: string[];
  scrolled: number[];
  jumps: { line: number; start: number }[];
  notices: Notice[];
  chips: { onRefresh: () => void; destroyed: boolean }[];
  noticeHandles: { destroyed: boolean }[];
  refreshed: number;
  advanced: number;
};

/** Real gesture, mint and commit; everything with a side effect is a recording fake. */
export function setup(
  outcome: () => Promise<IdentifiedOutcome> = () => Promise.resolve(answer({ path: "src/b.ts", line: 7 })),
  over: Partial<DefinitionControllerDeps> = {},
) {
  const w: World = {
    hint: { sha: SHA, path: PATH },
    route: { owner: "o", repo: "r", key: `main/${PATH}` },
    active: true,
    navigated: [],
    scrolled: [],
    jumps: [],
    notices: [],
    chips: [],
    noticeHandles: [],
    refreshed: 0,
    advanced: 0,
  };
  const lookupAt = vi.fn(outcome);
  const deps: DefinitionControllerDeps = {
    lookupAt,
    readHint: () => w.hint,
    readRoute: () => w.route,
    isMac: true,
    mint,
    commit,
    navigate: (url) => {
      w.navigated.push(url);
    },
    scrollToLine: (line) => {
      w.scrolled.push(line);
    },
    refresh: () => {
      w.refreshed++;
    },
    showStale: (onRefresh) => {
      const chip = { onRefresh, destroyed: false };
      w.chips.push(chip);
      return {
        destroy() {
          chip.destroyed = true;
        },
      } satisfies Handle;
    },
    notify: (n) => {
      w.notices.push(n);
      const h = { destroyed: false };
      w.noticeHandles.push(h);
      return {
        destroy() {
          h.destroyed = true;
        },
      };
    },
    session: {
      pushJump: (p) => {
        w.jumps.push(p);
      },
    },
    onAdvanced: () => {
      w.advanced++;
    },
    isActive: () => w.active,
    ...over,
  };
  return { w, deps, lookupAt, controller: createDefinitionController(deps) };
}
