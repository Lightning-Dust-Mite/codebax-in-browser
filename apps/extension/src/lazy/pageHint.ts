// Page-observed commit hint (CIB-25, ADR-0013): the ONE text the lazy chunk reads from the page DOM. It is the commit SHA GitHub's own
// embedded data says the page shows. It is an untrusted hint: it can only make the service worker REFUSE, it never selects a commit.
// Read per request (never cached across routes), never throws, never evaluates anything: JSON.parse on a size-capped string.
//
// Source: the single `script[type="application/json"][data-target="react-app.embeddedData"]` element, `payload.refInfo.currentOid`
// with `payload.refInfo.name` and `payload.path`. Any anomaly (no element, several elements, too large, unparseable, wrong shape, a SHA
// that is not 40 lower-case hex, a name/path that disagrees with the URL route) yields NO hint, and the request then carries no
// `observed`, so the service worker answers `identity-unverifiable`.

import { parseGithubUrl } from "../route";

export type PageHint = { readonly sha: string; readonly path: string };

/** A script element: `firstChild.length` (its text node's length) is read before `textContent` so an oversized text is never copied. */
export type HintNode = { textContent: string | null; firstChild?: { length?: number } | null };

/** The part of a Document the reader uses; the real `document` satisfies it, tests pass a fake. */
export interface HintRoot {
  querySelectorAll(selector: string): ArrayLike<HintNode>;
}

const SELECTOR = 'script[type="application/json"][data-target="react-app.embeddedData"]';

/** Longest embedded JSON text read (UTF-16 units). A bigger page has no hint: it is never truncated or partially parsed. */
export const MAX_EMBEDDED_CHARS = 4 * 1024 * 1024;

const SHA40 = /^[0-9a-f]{40}$/;

type Rec = Record<string, unknown> | undefined;
const rec = (x: unknown): Rec => (typeof x === "object" && x !== null ? (x as Rec) : undefined);

// The hint is read on every lookup, so the JSON.parse of an unchanged text is memoized (one entry, compared by string equality).
let last: [string, unknown] | null = null;

export function readPageHint(root: HintRoot, href: string): PageHint | null {
  try {
    const route = parseGithubUrl(href);
    const nodes = root.querySelectorAll(SELECTOR);
    const node = nodes[0];
    if (route === null || nodes.length !== 1 || (node?.firstChild?.length ?? 0) > MAX_EMBEDDED_CHARS) return null; // none or several: no hint; cap before the copy
    const text = node?.textContent;
    if (typeof text !== "string" || text.length > MAX_EMBEDDED_CHARS) return null;
    if (last?.[0] !== text) last = [text, JSON.parse(text)];
    const payload = rec(rec(last[1])?.payload);
    const oid = rec(payload?.refInfo)?.currentOid;
    const path = payload?.path;
    const name = rec(payload?.refInfo)?.name;
    if (typeof oid !== "string" || !SHA40.test(oid) || typeof path !== "string" || typeof name !== "string")
      return null;
    // Self-consistency with the URL: the page must display the file the URL names, at the commit the URL names (SHA route) or on the
    // branch the URL names (branch route). A SHA-named branch is a SHA route here too: the SW verifies the claim.
    if (route.sha === undefined ? `${name}/${path}` !== route.refAndPath : oid !== route.sha || path !== route.path)
      return null;
    return { sha: oid, path };
  } catch {
    return null;
  }
}
