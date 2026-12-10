// Pure helpers of the github.com fixture phase (CIB-38): the blob-page fixture builder, the request matchers, the observation-channel
// verdicts and the network allowance. No I/O here, so node:test covers them without a browser (ghLib.test.mjs).

/**
 * A GitHub-like Content-Security-Policy for the fixture document. DATED APPROXIMATION written from memory of github.com's header
 * (2026-12), NOT a capture of the live policy: the live header drifts and is NOT_VERIFIED here. What matters for the extension is its
 * shape: default-src 'none', script-src limited to GitHub's asset host (so no inline script runs in the page), frame-ancestors 'none'.
 */
export const GITHUB_CSP = [
  "default-src 'none'",
  "base-uri 'self'",
  "child-src github.githubassets.com github.com/assets-cdn/worker/ github.com/assets/",
  "connect-src 'self' uploads.github.com www.githubstatus.com collector.github.com api.github.com github.githubassets.com objects-origin.githubusercontent.com",
  "font-src github.githubassets.com",
  "form-action 'self' github.com gist.github.com",
  "frame-ancestors 'none'",
  "frame-src viewscreen.githubusercontent.com notebooks.githubusercontent.com",
  "img-src 'self' data: blob: github.githubassets.com media.githubusercontent.com avatars.githubusercontent.com",
  "manifest-src 'self'",
  "media-src github.com user-images.githubusercontent.com",
  "script-src github.githubassets.com",
  "style-src 'unsafe-inline' github.githubassets.com",
  "worker-src github.githubassets.com github.com/assets-cdn/worker/ github.com/assets/",
].join("; ");

const HTML_ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
export const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
/** JSON for an inline <script type="application/json">: `<` and the line separators cannot end the element or the text. */
export const jsonForScript = (v) =>
  JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

/** https://github.com/<owner>/<repo>/blob/<sha>/<path>, every path segment encoded. */
export function blobUrl({ owner, repo, sha, path }) {
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw new Error("sha must be 40 lower-case hex characters");
  return `https://github.com/${owner}/${repo}/blob/${sha}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** The text of the lines of a source file as GitHub renders them: one entry per line, the final newline does not start a line. */
export function sourceLines(source) {
  const lines = source.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function lineHtml(text, n) {
  const at = text.indexOf("//");
  const inner =
    at < 0
      ? escapeHtml(text)
      : `${escapeHtml(text.slice(0, at))}<span class="pl-c">${escapeHtml(text.slice(at))}</span>`;
  // The row is exactly what live github.com renders after hydration (live-run REPORT.md, tests/fixtures/github/blob-live-hydrated.html):
  // id + class only, no data-line-number, no data-code-text, no wrapper. ghLib.test.mjs fails if this drifts from the recorded sample.
  return `<div id="LC${n}" class="${ROW_CLASS}">${inner}</div>`;
}

export const ROW_CLASS =
  "react-code-text react-code-line-contents-no-virtualization react-file-line html-div";
const gutterHtml = (n) =>
  `<div data-line-number="${n}" class="react-line-number react-code-text" style="padding-right:16px">${n}</div>`;

/**
 * The fixture blob page: the DOM shape src/githubDom.ts and src/lazy/domHit.ts expect (cursor textarea, .react-code-lines, one
 * hydrated live-shaped row per line: `<div id="LC<n>" class="react-code-text ... react-file-line html-div">`, the number only on the gutter) and the embedded-data script src/lazy/pageHint.ts
 * reads (codeViewLayoutRoute.refInfo.currentOid === name === the URL's sha, path === the URL's file path). It carries NO script
 * that executes (the policy forbids inline script) and no sub-resource, so the page makes no request of its own.
 * Layout is fixed (header 40 px, lines 20 px) so a harness can aim a pointer without guessing.
 */
export function buildBlobPage({ owner, repo, sha, path, source }) {
  const url = blobUrl({ owner, repo, sha, path });
  const lines = sourceLines(source);
  const embedded = {
    payload: {
      codeViewLayoutRoute: {
        path,
        refInfo: { currentOid: sha, name: sha, refType: "tree" },
      },
    },
  };
  const html =
    `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(`${repo}/${path} at ${sha}`)}</title>` +
    `<style>body{margin:0;font:14px/20px monospace}#repos-header{height:40px;line-height:40px;background:#f6f8fa}` +
    `#cv{display:flex;position:relative}.react-line-numbers{width:68px;flex:none}.react-code-lines{flex:1}` +
    `.react-line-number{height:20px;text-align:right;box-sizing:border-box;padding-right:8px !important}.react-file-line{height:20px;white-space:pre}` +
    // Live github.com (LIVE-REPORT.md, CIB-85): the textarea is an absolutely positioned, transparent overlay on the code (pointer-events
    // auto, above the rows), holding the whole file text. It, not a row, is what elementFromPoint and caretPositionFromPoint return.
    `#read-only-cursor-text-area{position:absolute;z-index:1;left:68px;top:0;width:calc(100% - 68px);height:${lines.length * 20}px;` +
    `margin:0;padding:0;border:0;resize:none;overflow:hidden;white-space:pre;font:inherit;color:transparent;background:transparent;pointer-events:auto}</style></head>\n<body>\n` +
    `<header id="repos-header"><a id="header-link" href="/${owner}/${repo}">${escapeHtml(`${owner}/${repo}`)}</a></header>\n` +
    `<script type="application/json" data-target="react-app.embeddedData">${jsonForScript(embedded)}</script>\n` +
    `<div id="cv"><textarea id="read-only-cursor-text-area" aria-label="file content" readonly>\n${escapeHtml(lines.join("\n"))}</textarea><div class="react-line-numbers" style="pointer-events:auto">${lines.map((_, i) => gutterHtml(i + 1)).join("")}</div>` +
    `<div class="react-code-lines">${lines.map((t, i) => lineHtml(t, i + 1)).join("")}</div></div>\n</body>\n</html>\n`;
  const headers = [
    { name: "content-type", value: "text/html; charset=utf-8" },
    { name: "content-security-policy", value: GITHUB_CSP },
    { name: "x-frame-options", value: "deny" },
    { name: "cache-control", value: "no-store" },
  ];
  return { url, html, headers, lineCount: lines.length, lines };
}

/** What the harness does with a request the fixture page makes: the one blob URL gets the page, anything else on github.com a 404. */
export function classifyGithubRequest(url, pageUrl) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return "unparseable";
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com")
    return "not-github";
  return u.href === new URL(pageUrl).href ? "page" : "not-in-fixture";
}

/**
 * Is this the lazy chunk? Matches on the PATH SUFFIX of a chrome-extension: URL, never on the host: with use_dynamic_url the host is a
 * per-session id that is not the extension id. A query or fragment is ignored.
 */
export function isLazyUrl(url) {
  try {
    const u = new URL(url);
    return (
      u.protocol === "chrome-extension:" && u.pathname.endsWith("/lazy.js")
    );
  } catch {
    return false;
  }
}

/**
 * The lazy chunk's network REQUESTS, one per requestId. Hosted Chrome reports ONE request twice with the same requestId: first with the
 * use_dynamic_url host, then with the extension's real id (observed in the first hosted run, 47481018380), so events are not requests.
 * The first event of a request is kept.
 */
export function lazyNetworkRequests(network) {
  const seen = new Set();
  const out = [];
  for (const n of network) {
    if (!isLazyUrl(n.url)) continue;
    const key = n.requestId ?? `${n.seq}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

/**
 * Observations of the lazy chunk, each { channel, stage }, stage "pre" (before the trusted intent) or "post". Returns per-channel counts.
 * Channels: network (Network.requestWillBeSent), script (Debugger.scriptParsed), response/failure may be added by the caller.
 */
export function lazyCounts(observations) {
  const out = {};
  for (const o of observations) {
    out[o.channel] ??= { pre: 0, post: 0, total: 0 };
    out[o.channel][o.stage] += 1;
    out[o.channel].total += 1;
  }
  return out;
}

/**
 * Delivery: at least one channel saw the chunk and EVERY channel that saw it saw it exactly once (a second intent, a second load or a
 * duplicate import() would show as 2). `provenChannels` are the channels that saw it at all: only they can back a dormancy claim.
 */
export function evaluateDelivery(observations) {
  const counts = lazyCounts(observations);
  const provenChannels = Object.keys(counts).filter((c) => counts[c].post >= 1);
  const ok =
    provenChannels.length >= 1 &&
    Object.values(counts).every((c) => c.total === 1);
  return { ok, counts, provenChannels };
}

/**
 * Dormancy: no request or script for the chunk BEFORE the intent, on any channel. An absence is only evidence on a channel that is
 * shown to see the chunk, so the verdict is PASS only when some channel saw it after the intent and none saw it before. When no channel
 * did, the result is NOT_VERIFIED (the observers may simply be blind), never PASS.
 */
export function evaluateDormancy(observations) {
  const counts = lazyCounts(observations);
  const early = Object.entries(counts).filter(([, c]) => c.pre > 0);
  const proven = Object.keys(counts).filter((c) => counts[c].post >= 1);
  if (early.length > 0)
    return {
      status: "FAIL",
      reason: "the chunk was seen before any trusted intent",
      counts,
      provenChannels: proven,
    };
  if (proven.length === 0)
    return {
      status: "NOT_VERIFIED",
      reason:
        "no observation channel is proven to see lazy.js (it was not seen after the intent either)",
      counts,
      provenChannels: proven,
    };
  return {
    status: "PASS",
    reason: "zero before the intent on channels that saw it after",
    counts,
    provenChannels: proven,
  };
}

/**
 * The isolated-world context of THIS extension's content script among the Runtime.executionContextCreated contexts. An isolated world's
 * `name` is the extension's name; its origin may be the page's or the extension's, so either is accepted. The page's own main world
 * (auxData.isDefault true) never qualifies.
 */
export function pickIsolatedContext(contexts, { extensionId, extensionName }) {
  return (
    contexts.find(
      (c) =>
        c.auxData?.type === "isolated" &&
        c.auxData?.isDefault !== true &&
        (c.name === extensionName ||
          String(c.origin ?? "").startsWith(
            `chrome-extension://${extensionId}`,
          )),
    ) ?? null
  );
}

/** Names present in `after` but not in `before`, sorted. */
export const addedNames = (before, after) => {
  const had = new Set(before);
  return after.filter((n) => !had.has(n)).sort();
};

/** Centre of a { left, top, width, height } rectangle in viewport CSS pixels, rounded. */
export const centreOf = (r) => ({
  x: Math.round(r.left + r.width / 2),
  y: Math.round(r.top + r.height / 2),
});

/** Does a recorded CSP violation (any channel's raw shape) concern the lazy chunk? */
export function violationNamesLazy(v) {
  try {
    return /lazy\.js/.test(JSON.stringify(v.detail ?? v));
  } catch {
    return false;
  }
}

/**
 * Is this entry a GET from this extension's service worker to api.github.com for the fixture repository (by name or by id)?
 * @param {{ method?: string, targetType?: string, targetUrl?: string }} entry
 * @param {URL} u the parsed entry URL
 * @param {{ owner: string, repo: string, repoId: number }} apiExpect
 */
function isFixtureApiRequest(entry, u, extensionId, apiExpect) {
  if (
    u.protocol !== "https:" ||
    u.hostname !== "api.github.com" ||
    u.port !== "" ||
    u.username !== "" ||
    u.password !== ""
  )
    return false;
  if (entry.method !== "GET" || entry.targetType !== "service_worker")
    return false;
  if (
    typeof entry.targetUrl !== "string" ||
    !entry.targetUrl.startsWith(`chrome-extension://${extensionId}/`)
  )
    return false;
  const byName = `/repos/${apiExpect.owner}/${apiExpect.repo}`;
  const byId = `/repositories/${apiExpect.repoId}`;
  if (
    [byName, byId].some(
      (p) => u.pathname === p || u.pathname.startsWith(`${p}/`),
    )
  )
    return true;
  // CIB-25: a redirect to ANOTHER repository id, which the harness answers itself, only for the refs read the worker pins to a repository.
  return (apiExpect.redirectRepoIds ?? []).some(
    (id) =>
      Number.isSafeInteger(id) &&
      id !== apiExpect.repoId &&
      u.pathname.startsWith(`/repositories/${id}/git/matching-refs/`),
  );
}

/**
 * CIB-99: the one extra GET the index flow lets the service worker make: the codeload tarball of exactly `<owner>/<repo>` at one of the
 * commits in `apiExpect.tarballShas` (the harness answers it through Fetch.fulfillRequest, so nothing leaves the machine). No other host,
 * method, repository, path shape or commit.
 */
function isFixtureTarballRequest(entry, u, extensionId, apiExpect) {
  if (
    u.protocol !== "https:" ||
    u.hostname !== "codeload.github.com" ||
    u.port !== "" ||
    u.username !== "" ||
    u.password !== "" ||
    u.search !== ""
  )
    return false;
  if (entry.method !== "GET" || entry.targetType !== "service_worker")
    return false;
  if (
    typeof entry.targetUrl !== "string" ||
    !entry.targetUrl.startsWith(`chrome-extension://${extensionId}/`)
  )
    return false;
  return (apiExpect.tarballShas ?? []).some(
    (sha) =>
      u.pathname === `/${apiExpect.owner}/${apiExpect.repo}/tar.gz/${sha}`,
  );
}

/**
 * The network verdict of an entry of THIS phase, or null when the phase has no special allowance for it:
 *  - a github.com request the harness itself answered through Fetch.fulfillRequest (its requestId is in `handledIds`): no real network;
 *  - the lazy chunk on the dynamic-URL host the isolated world reported for this extension (`lazyHost`), exactly path /lazy.js.
 *  - the wired chunk's shard request reaches THIS extension's service worker, which asks the GitHub API about the FIXTURE repository
 *    (`apiExpect`, with `extensionId`): a GET from that service worker to api.github.com for exactly that repository. The resolver rule
 *    still fails the lookup (nothing leaves the machine), so this records that the page -> chunk -> worker path ran; it allows no other
 *    host, method, path, repository or target.
 * Anything else, including a github.com request the harness did NOT answer, gets no allowance and so fails the run's network verdict.
 */
export function allowedCategory(
  entry,
  { handledIds, lazyHost, extensionId = null, apiExpect = null },
) {
  let u;
  try {
    u = new URL(entry.url);
  } catch {
    return null;
  }
  if (
    extensionId !== null &&
    apiExpect !== null &&
    isFixtureApiRequest(entry, u, extensionId, apiExpect)
  )
    return "extension-service-worker-fixture-api-request";
  if (
    extensionId !== null &&
    apiExpect !== null &&
    isFixtureTarballRequest(entry, u, extensionId, apiExpect)
  )
    return "extension-service-worker-fixture-tarball-request";
  if (
    u.protocol === "https:" &&
    u.hostname === "github.com" &&
    handledIds.has(entry.requestId)
  )
    return "github-fixture-fulfilled-by-harness";
  if (
    u.protocol === "chrome-extension:" &&
    lazyHost !== null &&
    u.host === lazyHost &&
    u.pathname === "/lazy.js"
  )
    return "extension-dynamic-url-lazy-chunk";
  return null;
}

/** Network entries naming github.com that the harness did not answer. Must be empty: it is what "no real network" means here. */
export const unhandledGithubRequests = (network, handledIds) =>
  network.filter((n) => {
    try {
      return (
        new URL(n.url).hostname === "github.com" && !handledIds.has(n.requestId)
      );
    } catch {
      return false;
    }
  });

/**
 * The steps of the phase that stay NOT_VERIFIED with their reason (the click, usages and dormancy steps are observed in ghPhase.mjs
 * since CIB-27; they need the wired chunk, which only builds once the lazy-chunk gate allows its three calls).
 */
export const DEFERRED_STEPS = [
  {
    id: "live-github-dom-and-csp",
    reason:
      "the DOM and the Content-Security-Policy are a dated approximation, not captured from github.com",
  },
  {
    id: "live-soft-navigation-fails-closed",
    reason:
      "fixture pushState only (embedded data unchanged); GitHub's own client navigation and its payload refresh are NOT observed in the harness: the live run is the evidence",
  },
];

/**
 * CIB-99: when the service worker idle-stops and restarts, DevTools replays the entries it already delivered (same target, same
 * original timestamps) while the worker is attached; measured on a real run: two bursts of 10 entries, each a copy of the controls'.
 * Identity of a recorded signal is therefore NOT its text but where and when it originated:
 *  - a log / console entry: the target id, the channel, the detail AND the entry's original `entryTimestamp` (sub-millisecond);
 *  - an Audits issue (no timestamp exists): the target id, the channel and the full detail, which names the script id, line and column
 *    of the blocked call or eval and the blocked URL.
 * Signals of other channels (DOM event, blocked request) are live events and are never replayed, so never set aside.
 */
export function replayIdentity(v) {
  if (typeof v.targetId !== "string" || v.targetId === "" || v.targetId === "?")
    return null;
  const base = [v.channel, v.targetType, v.targetId, v.detail];
  if (v.channel === "audits") return JSON.stringify(base);
  if (
    ["log", "runtime-console", "runtime-exception"].includes(v.channel) &&
    typeof v.entryTimestamp === "number"
  )
    return JSON.stringify([...base, v.entryTimestamp]);
  return null;
}

/**
 * Splits the phase's recorded signals into those that count and those that replay a signal of another phase: same identity (see
 * replayIdentity). A genuine new violation never matches: it has its own timestamp (or script location), even when its text is the same.
 * Replayed signals are returned, not dropped, so the evidence lists them.
 */
export function splitReplayedSignals(violations, phaseName) {
  const earlier = new Set(
    violations
      .filter((v) => v.phase !== phaseName)
      .map(replayIdentity)
      .filter((k) => k !== null),
  );
  const counted = [];
  const replayed = [];
  for (const v of violations) {
    if (v.phase !== phaseName) continue;
    const id = replayIdentity(v);
    if (id !== null && earlier.has(id)) replayed.push(v);
    else counted.push(v);
  }
  return { counted, replayed };
}

/**
 * Page-target CSP signals the phase may see without failing, each with a justification. EMPTY today: the fixture page has no
 * sub-resource and no inline script, so any page CSP signal is unexpected. An entry matches when its `contains` text occurs in the
 * signal's JSON.
 */
export const EXPECTED_PAGE_CSP = [];

/**
 * The phase's CSP verdict, at least as strict as the global check it is exempted from: ANY signal on a page target fails unless it
 * matches a declared expected entry (with a justification); ANY signal on a non-page target fails; a signal naming lazy.js or a
 * CSP-blocked request fails (even if declared: a block of the lazy import is never expected).
 * `violations` are the phase's recorded violations ({ targetType, detail }), `failures` its loadingFailed entries.
 */
export function judgeCsp(violations, failures, expected = EXPECTED_PAGE_CSP) {
  for (const e of expected)
    if (typeof e.contains !== "string" || !e.justification)
      throw new Error("expected CSP entry needs contains and justification");
  const text = (v) => {
    try {
      return JSON.stringify(v.detail ?? v);
    } catch {
      return "";
    }
  };
  const declared = (v) => expected.some((e) => text(v).includes(e.contains));
  const lazyNamed = violations.filter(violationNamesLazy);
  const blockedRequests = failures.filter((f) => f.blockedReason === "csp");
  const extension = violations.filter((v) => v.targetType !== "page");
  const unexpectedPage = violations.filter(
    (v) => v.targetType === "page" && !declared(v),
  );
  return {
    ok:
      lazyNamed.length === 0 &&
      blockedRequests.length === 0 &&
      extension.length === 0 &&
      unexpectedPage.length === 0,
    totalSignals: violations.length,
    unexpectedPage,
    extension,
    lazyNamed,
    blockedRequests,
  };
}

/** Modifier bits of Input.dispatchMouseEvent. */
export const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

/** The definition-click modifier for the browser's platform string (Cmd on a Mac, Ctrl elsewhere), as the extension decides it. */
export const definitionModifier = (platform) =>
  /^Mac/i.test(String(platform)) ? MOD.meta : MOD.ctrl;

/**
 * Judge the document navigations the harness answered after a definition click. A navigation is EXACT when it is a document request to
 * the same repository at exactly the displayed commit with a clean path (no empty, dot or dot-dot segment, no encoded dot or separator,
 * no query). Any other github.com document request after the click is WRONG: wrong-commit or wrong-repository navigation is
 * release-blocking and fails the phase.
 * `only`, when given, is the exact list of URLs the click may navigate to (for example the one expected declaration URL, or `[]` for a
 * control that must not navigate at all): a clean permalink at the displayed commit that is not in the list is WRONG too.
 * @param {{url: string, kind: string, resourceType?: string, t: number}[]} handled
 * @param {readonly string[] | null} [only]
 */
export function judgeClickNavigation(
  handled,
  { owner, repo, sha },
  sinceT,
  only = null,
) {
  const prefix = `https://github.com/${owner}/${repo}/blob/${sha}/`;
  const docs = handled.filter(
    (h) =>
      h.t >= sinceT &&
      h.kind === "not-in-fixture" &&
      h.resourceType === "Document",
  );
  const clean = (url) => {
    if (!url.startsWith(prefix)) return false;
    const rest = url.slice(prefix.length);
    return (
      rest !== "" &&
      // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
      !/[?\\]|%(?:2e|2f|5c)|[\u0000-\u001f]/i.test(rest) &&
      !rest.split("/").some((s) => s === "" || s === "." || s === "..")
    );
  };
  return {
    exact: docs
      .map((d) => d.url)
      .filter((u) => clean(u) && (only === null || only.includes(u))),
    wrong: docs
      .map((d) => d.url)
      .filter((u) => !clean(u) || (only !== null && !only.includes(u))),
  };
}

/** Page expression: which of this extension's page UIs exist (open shadow roots under body), read from the DOM only. */
export const UI_STATE_EXPRESSION = `(() => {
  const out = { usages: false, indexing: false, stale: false, back: false, hosts: 0 };
  for (const c of document.body.children) {
    const r = c.shadowRoot;
    if (!r) continue;
    out.hosts += 1;
    if (r.querySelector('[aria-label="Code navigation: usages"]')) out.usages = true;
    if (r.querySelector('[aria-label="Code indexing"]')) out.indexing = true;
    const t = r.textContent || "";
    if (t.includes("This page may be out of date")) out.stale = true;
    if (t.includes("Back to line")) out.back = true;
  }
  return out;
})()`;

/**
 * The usages panel lives in a CLOSED shadow root, which no page expression can read. The DevTools DOM domain can (DOM.getDocument with
 * pierce). Read the tree it returns: is the panel region present, in which state, and which row buttons does it hold (their nodeIds, so a
 * caller can ask DOM.getBoxModel for a click point). Pure; an unreadable tree is "not present".
 * @param {any} root a DOM.getDocument result's `root`
 */
export function closedPanelFromTree(root) {
  const out = { usages: false, state: null, rowIds: [], regionId: null };
  const attr = (n, name) => {
    const a = n?.attributes ?? [];
    for (let i = 0; i + 1 < a.length; i += 2)
      if (a[i] === name) return a[i + 1];
    return null;
  };
  const light = (n) => [
    ...(n?.children ?? []),
    ...(n?.contentDocument ? [n.contentDocument] : []),
  ];
  // Only a region that is (1) inside a CLOSED shadow root, (2) whose host is a DIV that is a direct child of the page's BODY (where the
  // panel is mounted), (3) never nested under another shadow root, and (4) a DIV with the panel's label AND a non-null data-state (a
  // mounted view) counts. A light-DOM element a page script made with the same label, or one under a page shadow root, does not.
  const findBody = (n) => {
    if (n === null || typeof n !== "object") return null;
    if (n.nodeName === "BODY") return n;
    for (const k of light(n)) {
      const f = findBody(k);
      if (f !== null) return f;
    }
    return null;
  };
  const findRegion = (n) => {
    if (n === null || typeof n !== "object") return null;
    if (
      n.nodeName === "DIV" &&
      attr(n, "aria-label") === "Code navigation: usages" &&
      attr(n, "data-state") !== null
    )
      return n;
    for (const k of light(n)) {
      const f = findRegion(k);
      if (f !== null) return f;
    }
    return null;
  };
  const buttons = (n, acc) => {
    if (n === null || typeof n !== "object") return acc;
    if (n.nodeName === "BUTTON") acc.push(n.nodeId);
    for (const k of light(n)) buttons(k, acc);
    return acc;
  };
  const body = findBody(root);
  if (body === null) return out;
  for (const host of light(body)) {
    if (host.nodeName !== "DIV") continue;
    for (const sr of host.shadowRoots ?? []) {
      if (sr.shadowRootType !== "closed") continue;
      const region = findRegion(sr);
      if (region === null) continue;
      out.usages = true;
      out.state = attr(region, "data-state");
      out.regionId = region.nodeId ?? null;
      out.rowIds = buttons(region, []);
      return out;
    }
  }
  return out;
}

/**
 * The partial-index notice (CIB-97) lives in a CLOSED shadow root, like the usages panel: read it from a DOM.getDocument pierce tree. Only a
 * closed root of a DIV that is a direct child of BODY counts. Returns the visible text and the nodeIds of its BUTTONs with their labels.
 * @param {any} root a DOM.getDocument result's `root`
 */
export function closedNoticeFromTree(root) {
  const out = { text: "", buttons: [] };
  const light = (n) => [
    ...(n?.children ?? []),
    ...(n?.contentDocument ? [n.contentDocument] : []),
  ];
  const findBody = (n) => {
    if (n === null || typeof n !== "object") return null;
    if (n.nodeName === "BODY") return n;
    for (const k of light(n)) {
      const f = findBody(k);
      if (f !== null) return f;
    }
    return null;
  };
  const walk = (n) => {
    if (n === null || typeof n !== "object") return;
    if (n.nodeType === 3 && typeof n.nodeValue === "string")
      out.text += n.nodeValue;
    if (n.nodeName === "STYLE") return;
    if (n.nodeName === "BUTTON")
      out.buttons.push({
        nodeId: n.nodeId,
        label: (n.children ?? [])
          .map((c) => (typeof c.nodeValue === "string" ? c.nodeValue : ""))
          .join(""),
      });
    for (const k of light(n)) walk(k);
  };
  const body = findBody(root);
  if (body === null) return out;
  for (const host of light(body)) {
    if (host.nodeName !== "DIV") continue;
    for (const sr of host.shadowRoots ?? [])
      if (sr.shadowRootType === "closed") walk(sr);
  }
  return out;
}

/** Page expression: the centre of the nth-character range [col, col+len) on a 1-based code line, as viewport coordinates, or null. */
export const tokenPointExpression = (line, col, len) => `(() => {
  const el = document.querySelector('.react-code-lines #LC${line}');
  if (!el) return null;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let at = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent || "";
    if (${col} >= at && ${col} + ${len} <= at + text.length) {
      const range = document.createRange();
      range.setStart(n, ${col} - at);
      range.setEnd(n, ${col} + ${len} - at);
      const r = range.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }
    at += text.length;
  }
  return null;
})()`;

/** A second commit of the fixture repository that exists for the fake API but has NO stored snapshot (a negative control). */
/** CIB-25: the id of ANOTHER repository that a redirected ref read points at (never the fixture's own id, 424242). */
export const REDIRECT_REPO_ID = 777777;
export const OTHER_SHA = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";

/**
 * The fake GitHub API the extension's service worker is given in the github phase (answered through Fetch interception on the worker
 * target; nothing leaves the machine). It answers ONLY the GETs the worker really makes to resolve a SHA route of the fixture repository,
 * and nothing else:
 *   /repos/<owner>/<repo>                                  -> { id }
 *   /repositories/<id>/git/matching-refs/heads|tags/<sha>  -> []   (no branch or tag is named like the commit)
 *   /repositories/<id>/git/commits/<sha>                   -> { sha } for a commit in `shas`, else 404
 * Any other method, host, path, repository id or sha is `null` (the caller answers 404 and records it as unexpected).
 * @param {string} method
 * @param {string} url
 * @param {{ owner: string, repo: string, repoId: number, shas: readonly string[] }} spec
 * @returns {{ status: number, body: unknown } | null}
 */
export function fixtureApiAnswer(method, url, spec) {
  if (method !== "GET") return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (
    u.protocol !== "https:" ||
    u.hostname !== "api.github.com" ||
    u.port !== "" ||
    u.username !== "" ||
    u.password !== ""
  )
    return null;
  const p = u.pathname;
  if (p === `/repos/${spec.owner}/${spec.repo}`)
    return {
      status: 200,
      body: { id: spec.repoId, full_name: `${spec.owner}/${spec.repo}` },
    };
  const base = `/repositories/${spec.repoId}/git/`;
  if (!p.startsWith(base)) return null;
  const rest = p.slice(base.length);
  const sha = /^[0-9a-f]{40}$/;
  let m = /^matching-refs\/(?:heads|tags)\/([0-9a-f]{40})$/.exec(rest);
  if (m !== null && sha.test(m[1] ?? ""))
    return spec.shas.includes(m[1] ?? "") ? { status: 200, body: [] } : null;
  m = /^commits\/([0-9a-f]{40})$/.exec(rest);
  if (m !== null)
    return spec.shas.includes(m[1] ?? "")
      ? { status: 200, body: { sha: m[1] } }
      : { status: 404, body: { message: "Not Found" } };
  return null;
}
