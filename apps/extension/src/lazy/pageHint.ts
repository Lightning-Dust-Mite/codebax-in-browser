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

/** The part of a Document the reader uses; the real `document` satisfies it, tests pass a fake. */
export interface HintRoot {
  querySelectorAll(selector: string): ArrayLike<{ textContent: string | null }>;
}

const SELECTOR = 'script[type="application/json"][data-target="react-app.embeddedData"]';

/** Longest embedded JSON text read (UTF-16 units). A bigger page has no hint: it is never truncated or partially parsed. */
export const MAX_EMBEDDED_CHARS = 4 * 1024 * 1024;

const SHA40 = /^[0-9a-f]{40}$/;

function record(x: unknown): Record<string, unknown> | null {
  return typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
}

export function readPageHint(root: HintRoot, href: string): PageHint | null {
  try {
    const route = parseGithubUrl(href);
    if (route === null) return null;
    const nodes = root.querySelectorAll(SELECTOR);
    if (nodes.length !== 1) return null; // none: no hint; several: ambiguous, so none
    const text = nodes[0]?.textContent;
    if (typeof text !== "string" || text.length === 0 || text.length > MAX_EMBEDDED_CHARS) return null;
    const payload = record(record(JSON.parse(text))?.payload);
    const refInfo = record(payload?.refInfo);
    if (payload === null || refInfo === null) return null;
    const { currentOid, name } = refInfo;
    const { path } = payload;
    if (typeof currentOid !== "string" || !SHA40.test(currentOid)) return null;
    if (typeof name !== "string" || name === "" || typeof path !== "string" || path === "") return null;
    // Self-consistency with the URL: the page must display the file the URL names, at the commit the URL names (SHA route) or on the
    // branch the URL names (branch route). A SHA-named branch is a SHA route here too: the SW verifies the claim.
    if (route.sha !== undefined) {
      if (currentOid !== route.sha || path !== route.path) return null;
    } else if (`${name}/${path}` !== route.refAndPath) return null;
    return { sha: currentOid, path };
  } catch {
    return null;
  }
}
