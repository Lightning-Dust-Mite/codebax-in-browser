// GitHub adapter DOM-change canary (CIB-44). Tier 2: manual or host-run, never a PR gate, never hosted CI (QUALITY-GATES.md).
// It fetches a handful of PUBLIC github.com pages anonymously (no token, no cookies, no browser) and judges the SERVER HTML against the
// contract the extension adapter reads: the embedded data hint (lazy/pageHint.ts), the code region and row markup (githubDom.ts) and the
// "unsupported route stays dormant" rule (route.ts). It reports MISMATCH when a selector or anchor no longer matches. What it cannot see:
// the HYDRATED DOM and a real Navigation API soft navigation need a browser; those are reported NOT_RUN, never inferred.
//
// Politeness: a quota reading first (the cold-click scheduler's parseRateLimit/affordable, because the runner and this canary share the
// host's IP), a hard request cap, a pause between GETs, redirects never followed, and on any 403/429/5xx the run STOPS (no retry, no
// evasion): the remaining targets are NOT_RUN and the exit code says rate limited.
//
// Tools may not import extension code, so the selectors below are a COPY; adapterCanary.test.mjs fails when they drift from githubDom.ts.

import { affordable, DEFAULT_CONFIG, parseRateLimit } from "../coldClickSchedule.mjs";
import { validateCanaryUrl } from "./canary.mjs";

export const SCHEMA = 1;
export const EXIT = Object.freeze({
  OK: 0,
  MISMATCH: 1,
  UNREACHABLE: 2,
  RATE_LIMITED: 3,
  BAD_TARGET: 4,
  TOO_LARGE: 5,
  BLOCKED: 6,
});
export const MAX_REQUESTS = 8;
export const MIN_GAP_MS = 3_000;
export const FETCH_TIMEOUT_MS = 15_000;
export const MAX_BODY_CHARS = 5 * 1024 * 1024;
export const RATE_LIMIT_URL = "https://api.github.com/rate_limit";

/** Copy of the selectors in apps/extension/src/githubDom.ts (the class names; the test compares them with the TS source). */
export const SELECTORS = Object.freeze({
  region: "react-code-lines",
  row: "react-file-line",
  cursorArea: "read-only-cursor-text-area",
  lineNumberAttr: "data-line-number",
  embeddedScript: 'script[type="application/json"][data-target="react-app.embeddedData"]',
});

const OID = "3541888878c4d303a8bc2ad61815f4e048f55a5d"; // sindresorhus/ky commit already used by tests/fixtures/github/blob-live-ssr.html
/** Representative pages. `kind`: blob (adapter active) or dormant (adapter must not engage). Paths are stable public files. */
export const TARGETS = Object.freeze([
  {
    id: "blob-permalink",
    kind: "blob",
    url: `https://github.com/sindresorhus/ky/blob/${OID}/source/core/constants.ts`,
  },
  { id: "blob-permalink-2", kind: "blob", url: `https://github.com/sindresorhus/ky/blob/${OID}/source/index.ts` },
  { id: "blob-branch", kind: "blob", url: "https://github.com/sindresorhus/ky/blob/main/source/core/constants.ts" },
  { id: "pr-files", kind: "dormant", url: "https://github.com/octocat/Hello-World/pull/1/files" },
]);

/** Blob URLs go through the existing strict validator; the one other shape allowed is a PR files URL. Returns href or null. */
export function validateTargetUrl(input) {
  const blob = validateCanaryUrl(input);
  if (blob !== null) return blob;
  const m =
    /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/pull\/([1-9][0-9]{0,8})\/files$/.exec(
      String(input),
    );
  return m === null ? null : m[0];
}

// ---- pure judging over server HTML --------------------------------------------------------------------------------------------

const SCRIPT_BLOCK = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const START_TAG = /<([a-zA-Z][\w-]*)\b([^>]*)>/g;
const ATTR = /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;

function attrsOf(text) {
  const out = new Map();
  for (const m of text.matchAll(ATTR))
    if (!out.has(m[1].toLowerCase())) out.set(m[1].toLowerCase(), m[2] ?? m[3] ?? "");
  return out;
}

/** Splits the server HTML into the embedded-data script texts and the start tags of everything else (script bodies are not scanned). */
export function scan(html) {
  const text = String(html ?? "");
  const embedded = [];
  for (const m of text.matchAll(SCRIPT_BLOCK)) {
    const a = attrsOf(m[1]);
    if (a.get("type") === "application/json" && a.get("data-target") === "react-app.embeddedData") embedded.push(m[2]);
  }
  const tags = [];
  for (const m of text.replace(SCRIPT_BLOCK, "<script></script>").matchAll(START_TAG))
    tags.push({ name: m[1].toLowerCase(), attrs: attrsOf(m[2]) });
  const hasClass = (t, c) => (t.attrs.get("class") ?? "").split(/\s+/).includes(c);
  return {
    embedded,
    regions: tags.filter((t) => hasClass(t, SELECTORS.region)),
    rows: tags.filter((t) => hasClass(t, SELECTORS.row)),
    cursorAreas: tags.filter((t) => t.attrs.get("id") === SELECTORS.cursorArea),
    release: tags.find((t) => t.name === "meta" && t.attrs.get("name") === "release")?.attrs.get("content") ?? null,
  };
}

const SHA40 = /^[0-9a-f]{40}$/;

/** The adapter's route rule for the URL: [owner, repo, sha-or-null, refAndPath, path]. Mirrors route.ts for a validated blob URL. */
function routeOf(href) {
  const segs = new URL(href).pathname.split("/").slice(1).map(decodeURIComponent);
  const rest = segs.slice(3);
  const sha = SHA40.test(rest[0]) ? rest[0] : null;
  return { sha, refAndPath: rest.join("/"), path: sha ? rest.slice(1).join("/") : null };
}

/** The hint rule of lazy/pageHint.ts: the payload must describe exactly the file and ref the URL names now. */
export function hintFor(embeddedText, href) {
  let r;
  try {
    r = JSON.parse(embeddedText)?.payload?.codeViewLayoutRoute;
  } catch {
    return { ok: false, why: "embedded data is not valid JSON" };
  }
  const oid = r?.refInfo?.currentOid;
  const name = r?.refInfo?.name;
  const path = r?.path;
  if (typeof oid !== "string" || !SHA40.test(oid) || typeof name !== "string" || typeof path !== "string")
    return {
      ok: false,
      why: "codeViewLayoutRoute lacks a 40-hex refInfo.currentOid, a string refInfo.name or a string path",
    };
  const route = routeOf(href);
  const agrees =
    route.sha === null
      ? `${name}/${path}` === route.refAndPath
      : oid === route.sha && name === oid && path === route.path;
  return agrees
    ? { ok: true, sha: oid, path }
    : { ok: false, why: "payload does not describe the URL's file/ref (stale or different page)" };
}

const check = (id, ok, detail) => ({ id, ok, detail });

/** Line number of a row as lineNumberOf in githubDom.ts: own data-line-number and/or id LC<n>; both present must agree. */
export function rowNumber(row) {
  const attr = row.attrs.get(SELECTORS.lineNumberAttr);
  const idm = /^LC([1-9][0-9]{0,8})$/.exec(row.attrs.get("id") ?? "");
  const fromAttr = attr === undefined ? null : /^[1-9][0-9]{0,8}$/.test(attr) ? Number(attr) : Number.NaN;
  const fromId = idm === null ? null : Number(idm[1]);
  if (Number.isNaN(fromAttr)) return null;
  if (fromAttr !== null && fromId !== null && fromAttr !== fromId) return null;
  return fromAttr ?? fromId;
}

/** Checks for a page the adapter is expected to serve (a blob view). Each failed check is a MISMATCH. */
export function judgeBlob(html, href) {
  const s = scan(html);
  const checks = [];
  checks.push(
    check("embedded-data-single", s.embedded.length === 1, `${s.embedded.length} react-app.embeddedData script(s)`),
  );
  const hint =
    s.embedded.length === 1
      ? hintFor(s.embedded[0], href)
      : { ok: false, why: "needs exactly one embedded data script" };
  checks.push(check("hint-matches-url", hint.ok, hint.ok ? `sha ${hint.sha}` : hint.why));
  checks.push(
    check("code-region-single", s.regions.length === 1, `${s.regions.length} .${SELECTORS.region} element(s)`),
  );
  const numbers = s.rows.map(rowNumber);
  const good = numbers.length > 0 && numbers.every((n) => n !== null);
  checks.push(
    check(
      "rows-numbered",
      good,
      `${s.rows.length} .${SELECTORS.row} row(s), ${numbers.filter((n) => n === null).length} unnumbered`,
    ),
  );
  const ascending = good && numbers.every((n, i) => i === 0 || n > numbers[i - 1]);
  checks.push(
    check("rows-ascending-unique", ascending, good ? `first ${numbers[0]}, last ${numbers.at(-1)}` : "no usable rows"),
  );
  return {
    ok: checks.every((c) => c.ok),
    checks,
    // Informational, never a failure: the textarea is added by the client after hydration, so server HTML does not carry it.
    observations: { cursorAreaInServerHtml: s.cursorAreas.length, githubRelease: s.release },
    hint: hint.ok ? { sha: hint.sha, path: hint.path } : null,
  };
}

/** Checks for a page the adapter must NOT engage on: a supported route would be a bug in the URL list, a code region would be news. */
export function judgeDormant(html) {
  const s = scan(html);
  return {
    ok: true,
    checks: [],
    observations: {
      codeRegions: s.regions.length,
      rows: s.rows.length,
      embeddedDataScripts: s.embedded.length,
      githubRelease: s.release,
    },
    note: "route.ts returns null for this URL, so the bootstrap stays dormant whatever the DOM is; observations only",
  };
}

/** Does the payload of one page describe ANOTHER page's URL? It must not (this is what rejects a stale payload after a soft nav). */
export function staleRejected(htmlA, hrefB) {
  const s = scan(htmlA);
  return s.embedded.length === 1 && hintFor(s.embedded[0], hrefB).ok === false;
}

// ---- the run ------------------------------------------------------------------------------------------------------------------

const defer = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * One canary run. All effects are injected, so every path is testable offline. Never retries, never follows redirects, stops on the
 * first 403/429/5xx. Verdicts: OK | MISMATCH | RATE_LIMITED | UNREACHABLE | BLOCKED | TOO_LARGE | BAD_TARGET; `partial` is true whenever a
 * target was NOT_RUN.
 */
export async function runAdapterCanary({
  targets = TARGETS,
  fetchImpl = fetch,
  sleep = defer,
  now = () => new Date().toISOString(),
  nowMs = () => Date.now(),
  gapMs = MIN_GAP_MS,
  maxRequests = MAX_REQUESTS,
  timeoutMs = FETCH_TIMEOUT_MS,
  provenance = {},
} = {}) {
  const report = {
    schema: SCHEMA,
    tool: "adapter-canary",
    tier: 2,
    startedAt: now(),
    provenance,
    requests: 0,
    quota: null,
    targets: [],
    softNav: {
      status: "NOT_RUN",
      note: "server-side contract only; a Navigation API transition in a real browser is NOT_RUN",
    },
    notRun: ["hydrated DOM (needs a browser)", "soft navigation in a browser", "textarea overlay"],
    verdict: "OK",
    partial: false,
  };
  const finish = (verdict, exit) => {
    report.verdict = verdict;
    report.partial = report.targets.some((t) => t.status === "NOT_RUN");
    report.finishedAt = now();
    return { exitCode: exit, report };
  };
  for (const t of targets) {
    if (validateTargetUrl(t.url) === null) {
      report.targets.push({ id: t.id, status: "NOT_RUN", reason: "url refused by the validator" });
      return finish("BAD_TARGET", EXIT.BAD_TARGET);
    }
  }
  const get = async (url, accept) => {
    if (report.requests >= maxRequests) throw Object.assign(new Error("request cap reached"), { cap: true });
    report.requests += 1;
    return fetchImpl(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": "codebax-adapter-canary/1 (read-only, anonymous)", accept },
    });
  };

  // 1. quota: the same reading and reserve rule as the cold-click scheduler; unreadable quota means no run, as there.
  try {
    const res = await get(RATE_LIMIT_URL, "application/json");
    const rate = res.status === 200 ? parseRateLimit(await res.json()) : null;
    if (rate === null) {
      report.quota = { readable: false, status: res.status };
      for (const t of targets) report.targets.push({ id: t.id, status: "NOT_RUN", reason: "quota unreadable" });
      return finish("BLOCKED", EXIT.BLOCKED);
    }
    report.quota = { readable: true, remaining: rate.remaining, limit: rate.limit, resetMs: rate.resetMs };
    if (affordable(rate, DEFAULT_CONFIG) < 1) {
      for (const t of targets)
        report.targets.push({ id: t.id, status: "NOT_RUN", reason: "api quota below the scheduler's reserve" });
      report.quota.waitUntilMs = rate.resetMs;
      return finish("BLOCKED", EXIT.BLOCKED);
    }
  } catch (e) {
    for (const t of targets) report.targets.push({ id: t.id, status: "NOT_RUN", reason: "quota request failed" });
    report.error = String(e?.message ?? e).slice(0, 200);
    return finish("UNREACHABLE", EXIT.UNREACHABLE);
  }

  // 2. pages, one at a time with a pause; stop at the first sign of throttling.
  const bodies = new Map();
  let stopped = null;
  for (const t of targets) {
    if (stopped !== null) {
      report.targets.push({ id: t.id, status: "NOT_RUN", reason: stopped });
      continue;
    }
    if (report.requests > 1) await sleep(gapMs);
    let res;
    let html = "";
    try {
      res = await get(t.url, "text/html");
      if (res.status === 200) html = await res.text();
    } catch (e) {
      stopped = e?.cap ? "request cap reached" : "unreachable";
      report.targets.push({
        id: t.id,
        url: t.url,
        status: e?.cap ? "NOT_RUN" : "UNREACHABLE",
        reason: stopped,
        error: String(e?.message ?? e).slice(0, 200),
      });
      if (!e?.cap) report.verdict = "UNREACHABLE";
      continue;
    }
    if (res.status === 403 || res.status === 429 || res.status >= 500) {
      stopped = `stopped after HTTP ${res.status}: no retry`;
      report.targets.push({
        id: t.id,
        url: t.url,
        status: "RATE_LIMITED",
        http: res.status,
        retryAfter: res.headers.get("retry-after"),
      });
      report.verdict = "RATE_LIMITED";
      continue;
    }
    if (res.status !== 200) {
      report.targets.push({
        id: t.id,
        url: t.url,
        status: "HTTP_STATUS",
        http: res.status,
        location: res.headers.get("location"),
      });
      if (report.verdict === "OK") report.verdict = "MISMATCH";
      continue;
    }
    if (html.length > MAX_BODY_CHARS) {
      report.targets.push({ id: t.id, url: t.url, status: "TOO_LARGE", bodyChars: html.length });
      if (report.verdict === "OK") report.verdict = "TOO_LARGE";
      continue;
    }
    bodies.set(t.id, html);
    const judged = t.kind === "blob" ? judgeBlob(html, t.url) : judgeDormant(html);
    report.targets.push({
      id: t.id,
      url: t.url,
      kind: t.kind,
      status: judged.ok ? "MATCH" : "MISMATCH",
      http: 200,
      fetchedAtMs: nowMs(),
      ...judged,
    });
    if (!judged.ok && report.verdict === "OK") report.verdict = "MISMATCH";
  }

  // 3. soft-nav contract on live data: page A's payload must be rejected for page B's URL (and accepted for its own).
  const [a, b] = ["blob-permalink", "blob-permalink-2"].map((id) => targets.find((t) => t.id === id));
  if (a && b && bodies.has(a.id) && bodies.has(b.id)) {
    const rejectsAB = staleRejected(bodies.get(a.id), b.url);
    const rejectsBA = staleRejected(bodies.get(b.id), a.url);
    report.softNav = {
      status: rejectsAB && rejectsBA ? "PARTIAL" : "MISMATCH",
      staleRejectedAtoB: rejectsAB,
      staleRejectedBtoA: rejectsBA,
      note: "server-side contract only; a Navigation API transition in a real browser is NOT_RUN",
    };
    if (!(rejectsAB && rejectsBA) && report.verdict === "OK") report.verdict = "MISMATCH";
  }

  const code = {
    OK: EXIT.OK,
    MISMATCH: EXIT.MISMATCH,
    RATE_LIMITED: EXIT.RATE_LIMITED,
    UNREACHABLE: EXIT.UNREACHABLE,
    TOO_LARGE: EXIT.TOO_LARGE,
  }[report.verdict];
  return finish(report.verdict, code);
}
