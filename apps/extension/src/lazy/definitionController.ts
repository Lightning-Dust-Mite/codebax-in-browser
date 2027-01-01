// Definition-gesture controller (CIB-25 PR1; NOT WIRED: nothing imports this file, so no bundle contains it). A fully injected
// composition of the pieces that already exist: a modifier-click becomes lookup -> identity check -> mint -> commit (or a same-file
// scroll), and every failure ends in a message or a chip, never in a retry.
//
// Rules:
// - The handler calls preventDefault() synchronously, before its first await, but only for a trusted definition click. Because
//   preventDefault flips `defaultPrevented` and classifyGesture refuses a handled event, the handler reads a FROZEN SNAPSHOT of the
//   event fields first and hands that snapshot (never the live event) to mint.
// - The reply's {sha, path} identity is the binding. It is strictly validated and compared with the page identity read NOW, before
//   anything is decided. The click-time hint is never used as the binding.
// - Cross-file navigation exists only as mint -> commit (one commit path), and the single navigation sink is injected.
// - No timers, no retries: one lookup per accepted click; a click while one is pending is ignored (a lookup that never settles keeps
//   later clicks swallowed until destroy: there is no timer to bound it); destroy drops late results.
// - If the injected sink throws, commit answers false although the sink may already have started something: reported as
//   "uncertain", never as a clean failure.

import type { ChunkOutcome } from "./chunk";
import { classifyGesture, freezeGesture, type GestureEvent } from "./gesture";
import type { CommitDeps, MintDeps, MintInput, RouteView, SameFile, VerifiedNav } from "./navigate";
import { MAX_PATH } from "./navTarget";
import type { PageHint } from "./pageHint";
import { clearError } from "./surface";

/** A chunk outcome whose answer carries the {sha, path} the service-worker reply named (validated here, not trusted). */
export type IdentifiedOutcome = ChunkOutcome extends infer O
  ? O extends unknown
    ? Omit<O, "identity"> & { readonly identity?: unknown }
    : never
  : never;

/** The click event slice the handler reads. A real MouseEvent satisfies it. */
export interface ClickEvent extends GestureEvent {
  readonly clientX: number;
  readonly clientY: number;
  preventDefault(): void;
}

export type Handle = { destroy(): void };

export type Notice =
  | { readonly kind: "unindexed"; readonly text: string; readonly offer: { readonly label: string; run(): void } }
  | { readonly kind: "no-definition"; readonly text: string }
  | { readonly kind: "incomplete"; readonly text: string }
  | { readonly kind: "partial"; readonly text: string; follow?(event: GestureEvent): void }
  | { readonly kind: "cloud"; readonly text: string; follow?(event: GestureEvent): void }
  | { readonly kind: "unavailable"; readonly text: string };

export const UNINDEXED_TEXT = "This version is not indexed yet.";
export const OFFER_LABEL = "Index this version";
export const NO_DEFINITION_TEXT = "No definition found.";
export const INCOMPLETE_TEXT = "Not found in this version's partial index.";
const partialText = (path: string, line: number): string => `Partial index: definition at ${path}, line ${line}.`;
const cloudText = (path: string, line: number): string =>
  `Cloud answer, not checked on this device: ${path}, line ${line}.`;
export const UNAVAILABLE_TEXT = "Go to definition is unavailable.";
export const UNREADABLE_TEXT = "Could not read this line. Try clicking directly on the name.";
export const UNCERTAIN_TEXT = "Navigation may not have completed.";

export interface DefinitionControllerDeps {
  /** Token under a point -> outcome; may reject or never settle (a rejection is `unavailable`). */
  lookupAt(x: number, y: number): Promise<IdentifiedOutcome>;
  /** The page-observed identity NOW (every call). */
  readHint(): PageHint | null;
  readRoute(): RouteView | null;
  isMac: boolean;
  /** The navigation guard (navigate.ts), injected. */
  mint(input: MintInput, deps: MintDeps): VerifiedNav | SameFile | null;
  commit(nav: VerifiedNav, deps: CommitDeps): boolean;
  /** The one navigation sink; receives a same-origin path-and-anchor URL only. */
  navigate(url: string): void;
  /** Same-file jump: bring `line` into view. */
  scrollToLine(line: number): void;
  /** The stale chip's Refresh action; runs only on an explicit user activation of the chip. */
  refresh(): void;
  showStale(onRefresh: () => void): Handle;
  notify(notice: Notice): Handle;
  /** Same-file jump stack (session.ts); receives the position the user jumped FROM. */
  session: { pushJump(position: { line: number; start: number }): void };
  /** Offered for an unindexed version; the host loads the advanced part. */
  onAdvanced(): void;
  /** User activation: `navigator.userActivation.isActive` in the page. */
  isActive(): boolean;
}

export type DefinitionResult =
  | "ignored" // not a trusted Cmd/Ctrl definition click: untouched, default action not prevented
  | "busy" // a lookup is already pending: this click is swallowed, not queued
  | "needs-reload" // no page hint: nothing sent
  | "stale" // the reply was for another commit or file, or the worker said stale
  | "unindexed"
  | "no-definition"
  | "partial" // a Tier A hit from a partial index in ANOTHER file: labelled, with an Open action; nothing is minted until Open is clicked
  | "cloud" // an answer computed by the signed-in Cloud: labelled, with an Open action; nothing is minted, scrolled or navigated until Open is clicked
  | "incomplete" // a partial index cannot answer: said plainly, no offer (ADR-0007 A9)
  | "unreadable" // the row could not be read (text mismatch, unrenderable row): a neutral message, nothing sent
  | "silent" // not a blob route, a miss, a comment or a string (not lookup targets): nothing to say
  | "scrolled"
  | "navigated"
  | "uncertain" // the sink threw: it may or may not have started a navigation
  | "unavailable"
  | "dropped"; // destroyed or superseded while pending: nothing shown

export interface DefinitionController {
  onClick(event: ClickEvent): Promise<DefinitionResult>;
  destroy(): void;
}

const MESSAGE_KINDS: ReadonlySet<string> = new Set(["unindexed", "external", "abstain", "no-symbol", "incomplete"]);

const SHA40 = /^[0-9a-f]{40}$/;

function parseIdentity(raw: unknown): { sha: string; path: string } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { sha, path } = raw as { sha?: unknown; path?: unknown };
  if (typeof sha !== "string" || !SHA40.test(sha)) return null;
  if (typeof path !== "string" || path === "" || path.length > MAX_PATH) return null;
  return { sha, path };
}

type Snapshot = { readonly gesture: GestureEvent; readonly x: number; readonly y: number };

function snapshot(e: ClickEvent): Snapshot | null {
  try {
    return Object.freeze({ gesture: freezeGesture(e), x: e.clientX, y: e.clientY });
  } catch {
    return null; // a throwing getter is not a click we can trust
  }
}

export function createDefinitionController(deps: DefinitionControllerDeps): DefinitionController {
  let destroyed = false;
  let pending = false;
  let epoch = 0;
  let chip: Handle | null = null;
  let notice: Handle | null = null;

  function clearNotice(): void {
    try {
      notice?.destroy();
    } catch {
      // a failing host handle never breaks the controller
    }
    notice = null;
  }

  function say(n: Notice): void {
    clearNotice();
    try {
      notice = deps.notify(n);
    } catch {
      notice = null;
    }
  }

  function stale(): void {
    clearNotice();
    try {
      chip?.destroy();
      chip = deps.showStale(() => {
        if (destroyed) return;
        try {
          deps.refresh();
        } catch {
          // the refresh sink failing is the host's concern; no retry
        }
      });
    } catch {
      chip = null;
    }
  }

  function unavailable(text = UNAVAILABLE_TEXT): DefinitionResult {
    say({ kind: "unavailable", text });
    return "unavailable";
  }

  function unreadable(): DefinitionResult {
    say({ kind: "unavailable", text: UNREADABLE_TEXT });
    return "unreadable";
  }

  function drifted(asked: PageHint | null, claimed: unknown): boolean {
    // True when the page no longer shows what it showed at click time, or a reply that names an identity names another one.
    const now = deps.readHint();
    if (now === null || asked === null || now.sha !== asked.sha || now.path !== asked.path) return true;
    if (claimed === undefined) return false;
    const id = parseIdentity(claimed);
    return id === null || id.sha !== now.sha || id.path !== now.path;
  }

  /** The one commit path: re-checks and spends the capability, then the injected sink. A sink that threw is "uncertain", never a clean failure. */
  function go(minted: VerifiedNav): DefinitionResult {
    let sinkCalled = false;
    const ok = deps.commit(minted, {
      readHint: deps.readHint,
      readRoute: deps.readRoute,
      isActive: deps.isActive,
      sink: (url) => {
        sinkCalled = true;
        deps.navigate(url);
      },
    });
    if (ok) return "navigated";
    if (sinkCalled) {
      unavailable(UNCERTAIN_TEXT);
      return "uncertain";
    }
    return unavailable();
  }

  function decide(out: IdentifiedOutcome, event: GestureEvent, asked: PageHint | null): DefinitionResult {
    if (typeof out !== "object" || out === null) return unavailable();
    // A message is shown only for a page that still displays the commit it displayed at the click: after a soft navigation or a push a
    // late reply says nothing about the page now showing, so the chip replaces any message.
    if (out.kind !== "answer" && MESSAGE_KINDS.has(out.kind) && drifted(asked, out.identity)) {
      stale();
      return "stale";
    }
    switch (out.kind) {
      case "answer": {
        const target = out.target;
        if (target === null) {
          if (drifted(asked, out.identity)) {
            stale();
            return "stale";
          }
          say({ kind: "no-definition", text: NO_DEFINITION_TEXT });
          return "no-definition";
        }
        const identity = parseIdentity(out.identity);
        if (
          identity === null ||
          typeof target !== "object" ||
          typeof target.path !== "string" ||
          !Number.isInteger(target.line)
        )
          return unavailable(); // malformed reply: nothing is trusted
        const tok = out.token;
        const okPos = (n: unknown, min: number) =>
          Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= 1_000_000;
        if (typeof tok !== "object" || tok === null || !okPos(tok.line, 1) || !okPos(tok.start, 0))
          return unavailable();
        const shown = deps.readHint(); // the identity the page displays NOW, not at click time
        if (shown === null || shown.sha !== identity.sha || shown.path !== identity.path) {
          stale();
          return "stale";
        }
        const target2 = { path: target.path, line: target.line };
        const label = partialText(target.path, target.line);
        // A hit from a partial index in another file, and every Cloud answer (same file or not), is only OFFERED: the capability is minted at the
        // Open click (a plain trusted click), not here. A Cloud answer is computed on a server, so nothing here describes it as checked.
        const viaCloud = out.cloud === true;
        if (viaCloud || (out.partial === true && target.path !== identity.path)) {
          let spent = false;
          say({
            kind: viaCloud ? "cloud" : "partial",
            text: viaCloud ? cloudText(target.path, target.line) : label,
            follow(click) {
              if (destroyed || spent) return;
              spent = true;
              let minted: VerifiedNav | SameFile | null = null;
              try {
                minted = deps.mint(
                  { event: freezeGesture(click), via: "row", binding: identity, target: target2 },
                  { readHint: deps.readHint, readRoute: deps.readRoute, isMac: deps.isMac },
                );
              } catch {
                // fail closed below
              }
              if (minted?.kind === "verified-nav") go(minted);
              else if (minted?.kind === "same-file") {
                deps.session.pushJump({ line: tok.line, start: tok.start });
                deps.scrollToLine(minted.line);
              } else if (drifted(asked, identity)) stale();
              else unavailable();
            },
          });
          return viaCloud ? "cloud" : "partial";
        }
        const minted = deps.mint(
          { event, binding: identity, target: target2 },
          { readHint: deps.readHint, readRoute: deps.readRoute, isMac: deps.isMac },
        );
        if (minted === null) return unavailable();
        if (minted.kind === "same-file") {
          deps.session.pushJump({ line: tok.line, start: tok.start });
          deps.scrollToLine(minted.line);
          if (out.partial === true) say({ kind: "partial", text: label });
          return "scrolled";
        }
        return go(minted);
      }
      case "stale":
        stale();
        return "stale";
      case "unindexed":
        say({
          kind: "unindexed",
          text: UNINDEXED_TEXT,
          offer: {
            label: OFFER_LABEL,
            // Must be called only from an explicit user action on the offer (the host wires it to a click). It is also gated on the
            // injected user-activation reader, so a script calling it without activation does nothing.
            run: () => {
              if (!destroyed && deps.isActive()) deps.onAdvanced();
            },
          },
        });
        return "unindexed";
      case "external":
      case "abstain":
      case "no-symbol":
        say({ kind: "no-definition", text: NO_DEFINITION_TEXT });
        return "no-definition";
      case "incomplete":
        say({ kind: "incomplete", text: INCOMPLETE_TEXT });
        return "incomplete";
      case "no-token": // the line was readable and holds no name under the pointer (whitespace, punctuation, a number): nothing to say
        return "silent";
      case "unsupported-dom":
        // A token inside a comment or a string is deliberately not a lookup target; any other unreadable row is said, not swallowed.
        return out.reason === "comment" || out.reason === "string" ? "silent" : unreadable();
      case "not-a-blob-route":
        return "silent";
      default: // refused, unavailable and any unknown kind: fail closed
        return unavailable();
    }
  }

  async function onClick(e: ClickEvent): Promise<DefinitionResult> {
    if (destroyed) return "ignored";
    const snap = snapshot(e);
    if (snap === null || classifyGesture(snap.gesture, deps.isMac) !== "definition") return "ignored";
    try {
      e.preventDefault(); // synchronous: before any await, and after the snapshot
    } catch {
      // a failing preventDefault must not stop the (already trusted) gesture from being handled
    }
    if (pending) return "busy";
    clearError();
    try {
      if (deps.readHint() === null) {
        stale(); // soft navigation left no hint: nothing is sent, the user can refresh
        return "needs-reload";
      }
    } catch {
      return unavailable();
    }
    const asked = deps.readHint(); // the page identity at click time: used only to detect drift, never as a binding
    pending = true;
    const mine = ++epoch;
    let out: IdentifiedOutcome;
    try {
      out = await deps.lookupAt(snap.x, snap.y);
    } catch {
      out = { kind: "unavailable" };
    }
    if (destroyed || mine !== epoch) return "dropped";
    pending = false;
    try {
      return decide(out, snap.gesture, asked);
    } catch {
      return unavailable(); // an injected dependency threw: fail closed, never reject the listener
    }
  }

  return {
    onClick,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      epoch++;
      pending = false;
      clearNotice();
      try {
        chip?.destroy();
      } catch {
        // see clearNotice
      }
      chip = null;
    },
  };
}
