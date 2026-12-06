// Live github.com canary (CIB-27). The hosted harness uses a DATED APPROXIMATION of github.com's blob page and CSP (ghLib.mjs). This
// script compares that approximation with ONE public blob page fetched from the real github.com: the response CSP against the
// fixture's, and the server HTML against the DOM contract the extension reads (embedded data shape, code-line markup). Pure checks here;
// run.mjs does the single GET. It proves nothing about the extension running on github.com: it detects DRIFT between the fixture and
// the live page. Not a required check; it needs the network, which hosted PR CI deliberately does not have for this purpose.

import { GITHUB_CSP } from "../chrome-e2e/ghLib.mjs";

/** CSP header text -> Map(directive -> sorted source list). */
export function parseCsp(text) {
  const out = new Map();
  for (const part of String(text ?? "").split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out.set(name.toLowerCase(), sources.sort());
  }
  return out;
}

/**
 * Structural properties the extension's design relies on (these FAIL the canary) and a directive-by-directive drift report against the
 * fixture's approximation (informational: the live header changes often).
 */
export function judgeCsp(liveHeader, fixtureHeader = GITHUB_CSP) {
  const live = parseCsp(liveHeader);
  const fixture = parseCsp(fixtureHeader);
  const has = (d, s) => live.get(d)?.includes(s) === true;
  const problems = [];
  if (live.size === 0) problems.push("no content-security-policy header on the live page");
  else {
    if (!has("default-src", "'none'")) problems.push("default-src is not 'none'");
    if (has("script-src", "'unsafe-inline'") || has("script-src", "'unsafe-eval'"))
      problems.push("script-src allows inline or eval script");
    if (!live.has("script-src")) problems.push("no script-src directive");
    if (!has("frame-ancestors", "'none'")) problems.push("frame-ancestors is not 'none'");
  }
  const drift = [];
  for (const d of new Set([...live.keys(), ...fixture.keys()])) {
    const a = (live.get(d) ?? []).join(" ");
    const b = (fixture.get(d) ?? []).join(" ");
    if (a !== b) drift.push({ directive: d, live: live.has(d) ? a : null, fixture: fixture.has(d) ? b : null });
  }
  return { ok: problems.length === 0, problems, drift };
}

const EMBEDDED = /<script[^>]*data-target="react-app\.embeddedData"[^>]*>([\s\S]*?)<\/script>/;

/** Check the server HTML against what githubDom reads. Observations: each is reported, only the embedded-data shape fails. */
export function judgePage(html) {
  const problems = [];
  const m = EMBEDDED.exec(String(html ?? ""));
  let embedded = null;
  if (m === null) problems.push("no react-app.embeddedData script in the server HTML");
  else {
    try {
      const j = JSON.parse(m[1]);
      const route = j?.payload?.codeViewLayoutRoute;
      const oid = route?.refInfo?.currentOid;
      embedded = { path: route?.path ?? null, currentOid: oid ?? null, refType: route?.refInfo?.refType ?? null };
      if (typeof route?.path !== "string" || route.path === "")
        problems.push("embeddedData has no codeViewLayoutRoute.path");
      if (typeof oid !== "string" || !/^[0-9a-f]{40}$/.test(oid))
        problems.push("embeddedData refInfo.currentOid is not a 40-hex commit");
    } catch {
      problems.push("embeddedData is not valid JSON");
    }
  }
  const observations = {
    reactCodeLinesInServerHtml: /class="[^"]*react-code-lines[^"]*"/.test(html ?? ""),
    reactFileLineInServerHtml:
      /class="[^"]*react-file-line[^"]*"[^>]*data-line-number=/.test(html ?? "") ||
      /data-line-number="[^"]*"[^>]*class="[^"]*react-file-line/.test(html ?? ""),
    reposHeaderInServerHtml: /id="repos-header"/.test(html ?? ""),
  };
  return { ok: problems.length === 0, problems, embedded, observations };
}

/** The whole verdict for one fetched response. */
export function judgeLive({ status, cspHeader, html }) {
  const csp = judgeCsp(cspHeader);
  const page = judgePage(html);
  return { ok: status === 200 && csp.ok && page.ok, status, csp, page };
}
