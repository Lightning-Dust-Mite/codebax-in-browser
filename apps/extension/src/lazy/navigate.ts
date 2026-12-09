// Runtime-safe cross-file navigation guard (CIB-25, ADR-0004 / ADR-0013, founder design P3-1). NOT WIRED: no chunk file imports this
// file, and it can never navigate by itself: the one navigation sink is INJECTED by the caller (the future gate PR adds the real one).
//
// Why a runtime brand: "a static call-count restriction alone is not sufficient proof of runtime safety". `mint` is the only producer of
// a VerifiedNav and records each one in a private WeakSet; `commit` consumes it exactly once and re-checks every input that could have
// changed since the user gesture, synchronously, so nothing can interleave between the checks and the sink call.
//
// Same-file targets never reach the sink: `mint` returns a typed `same-file` result and the caller scrolls. A null result (stale,
// unindexed, external, unverified, untrusted gesture) never reaches commit. If the shard binding is still pending the caller shows
// "Loading..." and does not call mint at all.

import { classifyGesture, type GestureEvent, isPlainActivation } from "./gesture";
import { decideNavigation, sameCommitUrl } from "./navTarget";
import type { PageHint } from "./pageHint";

/** The current page route as the caller observes it NOW. `sha` is the URL's claimed SHA (SHA routes only); `key` is the raw ref-and-path. */
export type RouteView = { readonly owner: string; readonly repo: string; readonly key: string; readonly sha?: string };

export interface MintInput {
  readonly event: GestureEvent;
  /** `row`: the user activated a row or button in the extension's own panel host (a plain trusted click or Enter). Absent: a Cmd/Ctrl definition click. */
  readonly via?: "row";
  /** The {sha, path} the index/reply was computed for. */
  readonly binding: { readonly sha: string; readonly path: string };
  /** The declaration the reply names: a path in the same repository and a line. */
  readonly target: { readonly path: string; readonly line: number };
}

export interface MintDeps {
  readonly readHint: () => PageHint | null;
  readonly readRoute: () => RouteView | null;
  readonly isMac: boolean;
}

export interface CommitDeps {
  readonly readHint: () => PageHint | null;
  readonly readRoute: () => RouteView | null;
  /** User activation. Absent means false. */
  readonly isActive?: () => boolean;
  /** The injected navigation sink; receives a same-origin path-and-anchor URL only. */
  readonly sink: (url: string) => void;
}

export type SameFile = { readonly kind: "same-file"; readonly line: number };

export type VerifiedNav = {
  readonly kind: "verified-nav";
  readonly owner: string;
  readonly repo: string;
  readonly routeKey: string;
  readonly routeSha: string | undefined;
  readonly sha: string;
  /** The displayed file at mint time. */
  readonly path: string;
  readonly targetPath: string;
  readonly line: number;
  readonly url: string;
};

const minted = new WeakSet<object>();

/** A backslash or an encoded separator/dot-dot lookalike (%2F, %2E, %5C, any case) in a target path: refused, never re-encoded. */
const UNSAFE_PATH = /\\|%(?:2[ef]|5c)/i;

/** Dot, dot-dot and empty segments, an encoded dot, separator, percent or NUL, a `..;` segment, a backslash or a control character: the page load would resolve these elsewhere. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const UNRESOLVABLE = /(?:^|\/)\.{1,2}(?:\/|#|$)|\/\/|\/\.\.;|%(?:2[ef]|5c|25|00)|\\|[\u0000-\u001f\u007f]/i;

const FINAL_URL = /^\/[^/]+\/[^/]+\/blob\/[0-9a-f]{40}\/[^?#\\]+#L[1-9]\d*$/;

/**
 * Mint a one-use navigation capability. Null unless: the gesture is a trusted definition click, the reply binding equals the CURRENT
 * page hint, the route agrees with the hint, and the target resolves to a same-commit URL built only from the verified sha.
 */
export function mint(input: MintInput, deps: MintDeps): VerifiedNav | SameFile | null {
  try {
    const trusted =
      input.via === "row" ? isPlainActivation(input.event) : classifyGesture(input.event, deps.isMac) === "definition";
    if (!trusted) return null;
    const hint = deps.readHint();
    const route = deps.readRoute();
    if (hint === null || route === null) return null;
    if (input.binding.sha !== hint.sha || input.binding.path !== hint.path) return null;
    if (route.sha !== undefined && route.sha !== hint.sha) return null;
    if (typeof input.target?.path !== "string" || UNSAFE_PATH.test(input.target.path)) return null;
    const decision = decideNavigation(
      { owner: route.owner, repo: route.repo, sha: hint.sha, path: hint.path },
      input.target,
    );
    if (decision === null) return null;
    if (decision.kind === "same-file") return { kind: "same-file", line: decision.line };
    const nav: VerifiedNav = Object.freeze({
      kind: "verified-nav" as const,
      owner: route.owner,
      repo: route.repo,
      routeKey: route.key,
      routeSha: route.sha,
      sha: hint.sha,
      path: hint.path,
      targetPath: input.target.path,
      line: input.target.line,
      url: decision.url,
    });
    minted.add(nav);
    return nav;
  } catch {
    return null;
  }
}

/**
 * Consume a minted capability and, only if every re-check passes, call the sink once. Synchronous: there is no await between the
 * checks and the sink call. Fails closed (false, sink not called) in the order below; the capability is spent by step 1 whatever
 * happens next, so a replay is always refused.
 */
export function commit(nav: VerifiedNav, deps: CommitDeps): boolean {
  try {
    if (typeof nav !== "object" || nav === null || !minted.delete(nav)) return false; // 1: forged, round-tripped or replayed
    const route = deps.readRoute(); // 2
    if (route === null || route.owner !== nav.owner || route.repo !== nav.repo || route.key !== nav.routeKey)
      return false;
    const hint = deps.readHint(); // 3
    if (hint === null || hint.sha !== nav.sha || hint.path !== nav.path) return false;
    if (route.sha !== undefined && route.sha !== nav.sha) return false;
    if (route.sha !== nav.routeSha) return false;
    if (UNSAFE_PATH.test(nav.targetPath)) return false;
    const url = sameCommitUrl({
      owner: nav.owner,
      repo: nav.repo,
      sha: nav.sha,
      path: nav.targetPath,
      line: nav.line,
    }); // 4
    if (url === null || url !== nav.url || url.startsWith("//") || UNRESOLVABLE.test(url) || !FINAL_URL.test(url))
      return false;
    if (deps.isActive?.() !== true) return false; // 5
    deps.sink(url); // 6
    return true;
  } catch {
    return false;
  }
}
