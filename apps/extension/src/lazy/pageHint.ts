// Page-observed commit hint (CIB-25, ADR-0013): the ONE text the lazy chunk reads from the page DOM. It is the commit SHA GitHub's own
// embedded data says the page shows. It is an untrusted hint: it can only make the service worker REFUSE, it never selects a commit.
// Read per request (never cached across routes), never throws, never evaluates anything: JSON.parse on a size-capped string.
//
// Source: the single `script[type="application/json"][data-target="react-app.embeddedData"]` element, `payload.codeViewLayoutRoute`
// (`refInfo.currentOid`, `refInfo.name`, `path`; `codeViewBlobLayoutRoute` as the fallback and cross-check; spike 2026-12-04). Any anomaly (no element, several elements, too large, unparseable, wrong shape, a SHA
// that is not 40 lower-case hex, a name/path that disagrees with the URL route) yields NO hint, and the request then carries no
// `observed`, so the service worker answers `identity-unverifiable`.

import { parseGithubUrl } from "../route";

export type PageHint = { readonly sha: string; readonly path: string };

export type HintNode = { textContent: string | null };

/** The part of a Document the reader uses; the real `document` satisfies it, tests pass a fake. */
export interface HintRoot {
  querySelectorAll(selector: string): ArrayLike<HintNode>;
}

const SELECTOR = 'script[type="application/json"][data-target="react-app.embeddedData"]';

/** Longest embedded JSON text read (UTF-16 units). A bigger page has no hint: it is never truncated or partially parsed. */
export const MAX_EMBEDDED_CHARS = 4 * 1024 * 1024;

const SHA40 = /^[0-9a-f]{40}$/;

type Route = { path?: unknown; refInfo?: { currentOid?: unknown; name?: unknown } };
type Embedded = { payload?: { codeViewLayoutRoute?: Route; codeViewBlobLayoutRoute?: Route } } | null;

// The hint is read on every lookup, so the JSON.parse of an unchanged text is memoized (one entry, compared by string equality).
let last: [string, Embedded] | null = null;

export function readPageHint(root: HintRoot, href: string): PageHint | null {
  try {
    const route = parseGithubUrl(href);
    const nodes = root.querySelectorAll(SELECTOR);
    const text = nodes[0]?.textContent as string; // null or undefined: JSON.parse("null") is no hint
    if (route === null || nodes.length !== 1 || (text?.length ?? 0) > MAX_EMBEDDED_CHARS) return null; // none or several: no hint
    if (last?.[0] !== text) last = [text, JSON.parse(text)];
    const payload = last[1]?.payload; // optional chaining is total over any parsed JSON value
    const other = payload?.codeViewBlobLayoutRoute;
    const r = payload?.codeViewLayoutRoute ?? other;
    const oid = r?.refInfo?.currentOid;
    const name = r?.refInfo?.name;
    const path = r?.path;
    if (typeof oid !== "string" || !SHA40.test(oid) || typeof name !== "string" || typeof path !== "string")
      return null;
    // Both route copies, when both are present, must say the same thing.
    if (
      other !== undefined &&
      (other.path !== path || other.refInfo?.name !== name || other.refInfo?.currentOid !== oid)
    )
      return null;
    // The payload is a snapshot taken at document load and is NOT refreshed by an in-app navigation: it must describe the file and the
    // ref the URL names now (text taken from the URL, never refType). Branch route: name/path === ref-and-path. SHA route: the commit,
    // the name (the SHA itself) and the path all equal the URL's. A stale payload (previous file) is therefore no hint.
    if (
      route.sha === undefined
        ? `${name}/${path}` !== route.refAndPath
        : oid !== route.sha || name !== oid || path !== route.path
    )
      return null;
    return { sha: oid, path };
  } catch {
    return null;
  }
}
