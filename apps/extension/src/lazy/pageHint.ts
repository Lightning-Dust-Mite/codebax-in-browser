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

function record(x: unknown): Record<string, unknown> | null {
  return typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
}

type Embedded = { currentOid: string; name: string; path: string };

// The hint is read on every lookup, so the JSON.parse of an unchanged text is memoized (one entry, compared by string equality).
let last: { text: string; parsed: Embedded | null } | null = null;

function parseEmbedded(text: string): Embedded | null {
  if (last !== null && last.text === text) return last.parsed;
  let parsed: Embedded | null = null;
  try {
    const payload = record(record(JSON.parse(text))?.payload);
    const refInfo = record(payload?.refInfo);
    const currentOid = refInfo?.currentOid;
    const name = refInfo?.name;
    const path = payload?.path;
    if (
      typeof currentOid === "string" &&
      SHA40.test(currentOid) &&
      typeof name === "string" &&
      name !== "" &&
      typeof path === "string" &&
      path !== ""
    )
      parsed = { currentOid, name, path };
  } catch {
    parsed = null;
  }
  last = { text, parsed };
  return parsed;
}

export function readPageHint(root: HintRoot, href: string): PageHint | null {
  try {
    const route = parseGithubUrl(href);
    if (route === null) return null;
    const nodes = root.querySelectorAll(SELECTOR);
    if (nodes.length !== 1) return null; // none: no hint; several: ambiguous, so none
    const node = nodes[0];
    const declared = node?.firstChild?.length;
    if (typeof declared === "number" && declared > MAX_EMBEDDED_CHARS) return null; // checked before the text is copied
    const text = node?.textContent;
    if (typeof text !== "string" || text.length === 0 || text.length > MAX_EMBEDDED_CHARS) return null;
    const parsed = parseEmbedded(text);
    if (parsed === null) return null;
    const { currentOid, name, path } = parsed;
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
