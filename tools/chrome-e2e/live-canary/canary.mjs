// Live github.com canary (CIB-27). The hosted harness uses a DATED APPROXIMATION of github.com's blob page and CSP (ghLib.mjs). This
// script compares that approximation with ONE public blob page fetched from the real github.com: the response CSP against the
// fixture's, and the server HTML against the DOM contract the extension reads (embedded data shape, code-line markup). Pure checks here;
// run.mjs does the single GET. It proves nothing about the extension running on github.com: it detects DRIFT between the fixture and
// the live page. Not a required check; it needs the network, which hosted PR CI deliberately does not have for this purpose.

import { GITHUB_CSP } from "../ghLib.mjs";

/** CSP header text -> Map(directive -> sorted source list). */
export function parseCsp(text) {
  const out = new Map();
  for (const part of String(text ?? "").split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    // CSP spec: when a directive appears more than once the FIRST wins and the rest are ignored.
    if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), sources.sort());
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

/**
 * The only URL shape the canary will GET: https://github.com/<owner>/<repo>/blob/<ref-and-path> with no credentials, port, query or
 * fragment. Returns the normalized href or null. The host is compared exactly (no suffix match, no userinfo trick).
 */
export function validateCanaryUrl(input) {
  const raw = String(input);
  // Judged on the RAW text, before URL normalization can resolve ".." or decode anything: literal prefix, no userinfo (even an empty
  // one), no backslash, no dot segment (also percent-encoded), no control or whitespace character.
  if (!raw.startsWith("https://github.com/")) return null;
  const odd = [...raw].some((c) => c === "\\" || /\s/.test(c) || c.charCodeAt(0) <= 0x1f || c.charCodeAt(0) === 0x7f);
  if (odd || raw.slice(8).split(/[?#]/)[0].includes("@")) return null;
  if (
    /(^|\/)(\.|%2e){1,2}(\/|$)/i.test(raw.slice("https://github.com".length).split(/[?#]/)[0]) ||
    /%2e|%2f|%5c/i.test(raw)
  )
    return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.port !== "" || u.username !== "" || u.password !== "")
    return null;
  // A bare "?" or "#" leaves u.search/u.hash empty after parsing, so the raw text is checked too.
  if (u.search !== "" || u.hash !== "" || /[?#]/.test(raw)) return null;
  const parts = u.pathname.split("/");
  if (
    parts.length < 6 ||
    parts[0] !== "" ||
    parts[3] !== "blob" ||
    parts.slice(1).some((p) => p === "" || p === "." || p === "..")
  )
    return null;
  if (!/^[A-Za-z0-9-]{1,39}$/.test(parts[1]) || !/^[A-Za-z0-9._-]{1,100}$/.test(parts[2])) return null;
  return u.href;
}

export const EXIT = { OK: 0, DRIFT: 1, UNREACHABLE: 2, HTTP_STATUS: 3, BAD_URL: 4, TOO_LARGE: 5 };
export const FETCH_TIMEOUT_MS = 15_000;
export const MAX_BODY_CHARS = 5 * 1024 * 1024;

/**
 * One GET and its verdict. `fetchImpl` and `writeFile` are injected so every path is testable without a network. Redirects are NOT
 * followed (a redirect could leave github.com): a 3xx is reported as HTTP_STATUS with its Location. Every outcome writes a JSON report
 * to `out` when given, including UNREACHABLE and BAD_URL.
 * @returns {Promise<{exitCode: number, report: object}>}
 */
export async function runCanary({
  url,
  fetchImpl = fetch,
  out = null,
  writeFile = null,
  now = () => new Date().toISOString(),
  onError = (m) => console.error(m),
  timeoutMs = FETCH_TIMEOUT_MS,
}) {
  const finish = (exitCode, report) => {
    // A report that cannot be written must not change the verdict: the exit code stays the verdict's (1 means drift, nothing else).
    if (out && writeFile) {
      try {
        writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
      } catch (e) {
        onError(`live-canary: could not write the report: ${String(e?.message ?? e).slice(0, 200)}`);
      }
    }
    return { exitCode, report };
  };
  const checked = validateCanaryUrl(url);
  if (checked === null)
    return finish(EXIT.BAD_URL, {
      verdict: "BAD_URL",
      inputLength: String(url).length, // never the input itself: it may carry credentials or tokens
      reason: "only https://github.com/<owner>/<repo>/blob/<ref>/<path> is allowed",
      fetchedAt: now(),
    });
  let res;
  let html;
  try {
    res = await fetchImpl(checked, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs), // a hung connection is UNREACHABLE, not a hung job
      headers: { "user-agent": "codebax-live-canary/1 (read-only, one GET)" },
    });
    html = res.status === 200 ? await res.text() : "";
  } catch (e) {
    return finish(EXIT.UNREACHABLE, {
      verdict: "UNREACHABLE",
      url: checked,
      error: String(e?.message ?? e).slice(0, 200),
      fetchedAt: now(),
    });
  }
  if (html.length > MAX_BODY_CHARS)
    return finish(EXIT.TOO_LARGE, {
      verdict: "TOO_LARGE",
      url: checked,
      statusOk: true,
      bodyChars: html.length,
      note: `body over ${MAX_BODY_CHARS} characters: not parsed`,
      fetchedAt: now(),
    });
  if (res.status !== 200) {
    return finish(EXIT.HTTP_STATUS, {
      verdict: "HTTP_STATUS",
      url: checked,
      status: res.status,
      statusOk: false,
      location: res.headers.get("location"),
      note: "not structural drift: a rate limit (429), a server error (5xx), a redirect (not followed) or a missing page",
      fetchedAt: now(),
    });
  }
  const judged = judgeLive({ status: 200, cspHeader: res.headers.get("content-security-policy"), html });
  return finish(judged.ok ? EXIT.OK : EXIT.DRIFT, {
    verdict: judged.ok ? "OK" : "DRIFT",
    url: checked,
    statusOk: true,
    fetchedAt: now(),
    ...judged,
  });
}
