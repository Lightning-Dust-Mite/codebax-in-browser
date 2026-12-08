import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import {
  EXIT,
  hintFor,
  judgeBlob,
  judgeDormant,
  MAX_REQUESTS,
  RATE_LIMIT_URL,
  rowNumber,
  runAdapterCanary,
  SELECTORS,
  scan,
  staleRejected,
  TARGETS,
  validateTargetUrl,
} from "./adapterCanary.mjs";

const SHA = "3541888878c4d303a8bc2ad61815f4e048f55a5d";
const A = `https://github.com/o/r/blob/${SHA}/a.ts`;
const B = `https://github.com/o/r/blob/${SHA}/b.ts`;
const BRANCH = "https://github.com/o/r/blob/main/src/a.ts";
const FIXTURES = new URL("../../../apps/extension/tests/fixtures/github/", import.meta.url);
const fixture = (n) => fs.readFileSync(new URL(n, FIXTURES), "utf8");

const embedded = (r) =>
  `<script type="application/json" data-target="react-app.embeddedData">${JSON.stringify({ payload: { codeViewLayoutRoute: r } })}</script>`;
const route = (name, path, oid = SHA) => ({ path, refInfo: { currentOid: oid, name } });
const rows = (n) =>
  Array.from(
    { length: n },
    (_, i) => `<div id="LC${i + 1}" class="react-file-line html-div" data-line-number="${i + 1}">x</div>`,
  ).join("");
const page = (r, body = `<div class="react-code-lines">${rows(3)}</div>`) =>
  `<html><head>${r === null ? "" : embedded(r)}<meta name="release" content="abc"></head><body>${body}</body></html>`;

test("selector copies match apps/extension/src/githubDom.ts (drift guard)", () => {
  const src = fs.readFileSync(new URL("../../../apps/extension/src/githubDom.ts", import.meta.url), "utf8");
  assert.ok(src.includes(`region: ".${SELECTORS.region}"`));
  assert.ok(src.includes(`row: ".${SELECTORS.region} .${SELECTORS.row}"`));
  assert.ok(src.includes(`cursorArea: "#${SELECTORS.cursorArea}"`));
  assert.ok(src.includes(`LINE_NUMBER_ATTR = "${SELECTORS.lineNumberAttr}"`));
  const hint = fs.readFileSync(new URL("../../../apps/extension/src/lazy/pageHint.ts", import.meta.url), "utf8");
  assert.ok(hint.includes(SELECTORS.embeddedScript));
});

test("scan reads the captured live SSR fixture: one region, four numbered rows, no cursor area", () => {
  const s = scan(fixture("blob-live-ssr.html"));
  assert.equal(s.regions.length, 1);
  assert.deepEqual(s.rows.map(rowNumber), [1, 2, 3, 4]);
  assert.equal(s.cursorAreas.length, 0);
});

test("scan reads the captured hydrated fixture: rows numbered from the id alone", () => {
  const s = scan(fixture("blob-live-hydrated.html"));
  assert.ok(s.rows.length > 0);
  assert.ok(s.rows.every((r) => rowNumber(r) !== null));
});

test("scan on a drifted fixture finds no region and no rows (negative control)", () => {
  const s = scan(fixture("drift-renamed-classes.html"));
  assert.equal(s.regions.length, 0);
  assert.equal(s.rows.length, 0);
});

test("rowNumber fails closed: disagreeing, malformed or absent numbers", () => {
  const row = (attrs) => ({ attrs: new Map(Object.entries(attrs)) });
  assert.equal(rowNumber(row({ "data-line-number": "3", id: "LC3" })), 3);
  assert.equal(rowNumber(row({ "data-line-number": "3", id: "LC4" })), null);
  assert.equal(rowNumber(row({ "data-line-number": "0" })), null);
  assert.equal(rowNumber(row({ id: "LC7" })), 7);
  assert.equal(rowNumber(row({})), null);
});

test("hintFor applies the pageHint rule: sha route, branch route, stale and malformed payloads", () => {
  assert.equal(hintFor(JSON.stringify({ payload: { codeViewLayoutRoute: route(SHA, "a.ts") } }), A).ok, true);
  assert.equal(
    hintFor(JSON.stringify({ payload: { codeViewLayoutRoute: route("main", "src/a.ts") } }), BRANCH).ok,
    true,
  );
  assert.equal(hintFor(JSON.stringify({ payload: { codeViewLayoutRoute: route(SHA, "a.ts") } }), B).ok, false);
  assert.equal(
    hintFor(JSON.stringify({ payload: { codeViewLayoutRoute: route("main", "src/a.ts", "short") } }), BRANCH).ok,
    false,
  );
  assert.equal(hintFor("not json", A).ok, false);
  assert.equal(hintFor("null", A).ok, false);
});

test("judgeBlob: a healthy page matches", () => {
  const v = judgeBlob(page(route(SHA, "a.ts")), A);
  assert.equal(v.ok, true);
  assert.equal(v.hint.sha, SHA);
  assert.equal(v.observations.githubRelease, "abc");
});

test("judgeBlob negative controls: each break is reported by its own check", () => {
  const failed = (html) =>
    judgeBlob(html, A)
      .checks.filter((c) => !c.ok)
      .map((c) => c.id);
  assert.deepEqual(failed(page(null)), ["embedded-data-single", "hint-matches-url"]);
  assert.deepEqual(failed(page(route(SHA, "other.ts"))), ["hint-matches-url"]);
  assert.deepEqual(failed(page(route(SHA, "a.ts"), "<p>no code</p>")), [
    "code-region-single",
    "rows-numbered",
    "rows-ascending-unique",
  ]);
  assert.deepEqual(
    failed(
      page(route(SHA, "a.ts"), `<div class="react-code-lines">${rows(2)}</div><div class="react-code-lines"></div>`),
    ),
    ["code-region-single"],
  );
  assert.deepEqual(
    failed(
      page(
        route(SHA, "a.ts"),
        `<div class="react-code-lines"><div class="react-file-line" id="LC2"></div><div class="react-file-line" id="LC1"></div></div>`,
      ),
    ),
    ["rows-ascending-unique"],
  );
  assert.deepEqual(failed(page(route(SHA, "a.ts")).replace(/<script.*?<\/script>/, (m) => m + m)), [
    "embedded-data-single",
    "hint-matches-url",
  ]);
  assert.equal(judgeBlob(page(route(SHA, "a.ts"), fixture("drift-renamed-classes.html")), A).ok, false);
});

test("a tag-like string inside the embedded data is not scanned as markup", () => {
  const r = { ...route(SHA, "a.ts"), note: '<div class="react-code-lines">' };
  assert.equal(scan(page(r, "")).regions.length, 0);
});

test("judgeDormant never fails and counts what it sees", () => {
  const v = judgeDormant(page(null, `<div class="react-code-lines">${rows(2)}</div>`));
  assert.equal(v.ok, true);
  assert.equal(v.observations.codeRegions, 1);
  assert.equal(v.observations.rows, 2);
});

test("staleRejected: another page's payload is rejected for this URL, its own is not", () => {
  assert.equal(staleRejected(page(route(SHA, "a.ts")), B), true);
  assert.equal(staleRejected(page(route(SHA, "a.ts")), A), false);
});

test("validateTargetUrl: blob and PR files only, no credentials, query or other shapes", () => {
  for (const t of TARGETS) assert.notEqual(validateTargetUrl(t.url), null, t.id);
  for (const bad of [
    "https://github.com/o/r/pull/1/files?x=1",
    "https://github.com/o/r/pull/x/files",
    "https://github.com/o/r/raw/main/a.ts",
    "https://github.com/o/r/tree/main",
    "http://github.com/o/r/pull/1/files",
    "https://u@github.com/o/r/pull/1/files",
    "https://github.com.evil.test/o/r/pull/1/files",
    "https://raw.githubusercontent.com/o/r/main/a.ts",
  ])
    assert.equal(validateTargetUrl(bad), null, bad);
});

// ---- scripted network ----
const TWO = TARGETS.filter((t) => t.id === "blob-permalink" || t.id === "blob-permalink-2");
function net(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const r = await handler(url, calls.length);
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: r.headers ?? {} });
  };
  return { fetchImpl, calls };
}
const quota = (remaining) =>
  JSON.stringify({ resources: { core: { limit: 60, remaining, used: 60 - remaining, reset: 2_000_000_000 } } });
const pageFor = (url) => page(route(SHA, new URL(url).pathname.split("/").slice(5).join("/")));
const opts = (n) => ({ sleep: async () => {}, fetchImpl: n.fetchImpl, targets: TWO });

test("run: all targets match, requests are anonymous, manual-redirect and capped", async () => {
  const n = net((url) => (url === RATE_LIMIT_URL ? { body: quota(60) } : { body: pageFor(url) }));
  const { exitCode, report } = await runAdapterCanary(opts(n));
  assert.equal(exitCode, EXIT.OK);
  assert.equal(report.verdict, "OK");
  assert.equal(report.partial, false);
  assert.equal(report.requests, 3);
  assert.equal(report.softNav.status, "PARTIAL");
  assert.equal(report.softNav.staleRejectedAtoB, true);
  for (const c of n.calls) {
    assert.equal(c.init.redirect, "manual");
    assert.equal(c.init.headers.authorization, undefined);
    assert.equal(c.init.headers.cookie, undefined);
  }
  assert.ok(n.calls.every((c) => c.url.startsWith("https://github.com/") || c.url === RATE_LIMIT_URL));
});

test("run: a drifted page is a MISMATCH with exit 1", async () => {
  const n = net((url) =>
    url === RATE_LIMIT_URL ? { body: quota(60) } : { body: page(route(SHA, "a.ts"), "<p>x</p>") },
  );
  const { exitCode, report } = await runAdapterCanary(opts(n));
  assert.equal(exitCode, EXIT.MISMATCH);
  assert.equal(report.targets[0].status, "MISMATCH");
});

test("run: a stale-payload-accepting pair is a soft-nav MISMATCH", async () => {
  // every page claims to be a.ts: page B's own payload does not describe B's URL
  const n = net((url) => (url === RATE_LIMIT_URL ? { body: quota(60) } : { body: page(route(SHA, "a.ts")) }));
  const { exitCode } = await runAdapterCanary(opts(n));
  assert.equal(exitCode, EXIT.MISMATCH);
});

test("run: HTTP 429 stops everything, no retry, rest NOT_RUN, exit 3", async () => {
  const n = net((url) =>
    url === RATE_LIMIT_URL ? { body: quota(60) } : { status: 429, headers: { "retry-after": "60" } },
  );
  const { exitCode, report } = await runAdapterCanary(opts(n));
  assert.equal(exitCode, EXIT.RATE_LIMITED);
  assert.equal(n.calls.length, 2);
  assert.equal(report.targets[0].retryAfter, "60");
  assert.equal(report.targets[1].status, "NOT_RUN");
  assert.equal(report.partial, true);
});

test("run: 503 and 403 also stop the run", async () => {
  for (const status of [503, 403]) {
    const n = net((url) => (url === RATE_LIMIT_URL ? { body: quota(60) } : { status }));
    const { exitCode } = await runAdapterCanary(opts(n));
    assert.equal(exitCode, EXIT.RATE_LIMITED, String(status));
    assert.equal(n.calls.length, 2);
  }
});

test("run: a 404 or a redirect is a MISMATCH, not rate limiting, and the run continues", async () => {
  const n = net((url, i) =>
    url === RATE_LIMIT_URL
      ? { body: quota(60) }
      : i === 2
        ? { status: 302, headers: { location: "https://evil.test/" } }
        : { body: pageFor(url) },
  );
  const { exitCode, report } = await runAdapterCanary(opts(n));
  assert.equal(exitCode, EXIT.MISMATCH);
  assert.equal(report.targets[0].location, "https://evil.test/");
  assert.equal(n.calls.length, 3);
});

test("run: low api quota blocks before any page request", async () => {
  const n = net(() => ({ body: quota(DEFAULT_RESERVE_MINUS_ONE) }));
  const { exitCode, report } = await runAdapterCanary(opts(n));
  assert.equal(exitCode, EXIT.BLOCKED);
  assert.equal(n.calls.length, 1);
  assert.equal(
    report.targets.every((t) => t.status === "NOT_RUN"),
    true,
  );
  assert.equal(report.quota.waitUntilMs, 2_000_000_000_000);
});
const DEFAULT_RESERVE_MINUS_ONE = 8; // reserve 5 + cost 4 needs 9

test("run: an unreadable quota blocks (no blind spending)", async () => {
  const n = net(() => ({ status: 200, body: "{}" }));
  const { exitCode } = await runAdapterCanary(opts(n));
  assert.equal(exitCode, EXIT.BLOCKED);
  assert.equal(n.calls.length, 1);
});

test("run: network failure is UNREACHABLE", async () => {
  const n = net((url) => {
    if (url === RATE_LIMIT_URL) return { body: quota(60) };
    throw new Error("ECONNRESET");
  });
  const { exitCode, report } = await runAdapterCanary(opts(n));
  assert.equal(exitCode, EXIT.UNREACHABLE);
  assert.equal(report.targets[1].status, "NOT_RUN");
});

test("run: the request cap bounds the number of GETs", async () => {
  const n = net((url) => (url === RATE_LIMIT_URL ? { body: quota(60) } : { body: pageFor(url) }));
  const { report } = await runAdapterCanary({ ...opts(n), maxRequests: 2 });
  assert.equal(n.calls.length, 2);
  assert.equal(report.targets.at(-1).status, "NOT_RUN");
  assert.ok(MAX_REQUESTS <= 10);
});

test("run: pauses between page requests with the injected sleep", async () => {
  const waits = [];
  const n = net((url) => (url === RATE_LIMIT_URL ? { body: quota(60) } : { body: pageFor(url) }));
  await runAdapterCanary({ ...opts(n), sleep: async (ms) => waits.push(ms), gapMs: 1234 });
  assert.deepEqual(waits, [1234]);
});

test("run: a refused target makes no request at all", async () => {
  const n = net(() => ({}));
  const { exitCode } = await runAdapterCanary({
    ...opts(n),
    targets: [{ id: "x", kind: "blob", url: "https://evil.test/o/r/blob/main/a.ts" }],
  });
  assert.equal(exitCode, EXIT.BAD_TARGET);
  assert.equal(n.calls.length, 0);
});

test("the default targets stay within the request budget", () => {
  assert.ok(TARGETS.length + 1 <= MAX_REQUESTS);
});
