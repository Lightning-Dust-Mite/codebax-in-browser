// Unit tests of the github.com fixture phase helpers. Run with: node --test tools/chrome-e2e/ghLib.test.mjs
// (chrome-e2e.yml runs harness.test.mjs only, which imports this file.)
import assert from "node:assert/strict";
import { test } from "node:test";
import { FILES, IDENTITY } from "./fixture.mjs";
import {
  addedNames,
  allowedCategory,
  blobUrl,
  buildBlobPage,
  centreOf,
  classifyGithubRequest,
  DEFERRED_STEPS,
  definitionModifier,
  EXPECTED_PAGE_CSP,
  escapeHtml,
  evaluateDelivery,
  evaluateDormancy,
  fixtureApiAnswer,
  GITHUB_CSP,
  isLazyUrl,
  jsonForScript,
  judgeClickNavigation,
  judgeCsp,
  lazyNetworkRequests,
  MOD,
  OTHER_SHA,
  pickIsolatedContext,
  sourceLines,
  splitReplayedSignals,
  tokenPointExpression,
  UI_STATE_EXPRESSION,
  unhandledGithubRequests,
  violationNamesLazy,
} from "./ghLib.mjs";

const SPEC = { ...IDENTITY, path: "src/main.ts", source: FILES["src/main.ts"] };
const stripTags = (h) =>
  h
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

test("blobUrl requires a 40-hex lower-case sha and encodes each segment", () => {
  assert.equal(
    blobUrl(SPEC),
    `https://github.com/fixture-owner/fixture-repo/blob/${IDENTITY.sha}/src/main.ts`,
  );
  assert.equal(
    blobUrl({ ...SPEC, path: "a b/c#d.ts" }).endsWith("/a%20b/c%23d.ts"),
    true,
  );
  assert.throws(() => blobUrl({ ...SPEC, sha: "ABCDEF".padEnd(40, "0") }));
  assert.throws(() => blobUrl({ ...SPEC, sha: "abc" }));
});

test("sourceLines drops only the final newline's empty line", () => {
  assert.deepEqual(sourceLines("a\nb\n"), ["a", "b"]);
  assert.deepEqual(sourceLines("a\n\nb"), ["a", "", "b"]);
  assert.deepEqual(sourceLines(""), [""]);
});

test("buildBlobPage: DOM shape the extension's selectors expect", () => {
  const p = buildBlobPage(SPEC);
  const lines = sourceLines(FILES["src/main.ts"]);
  assert.equal(p.url, blobUrl(SPEC));
  assert.equal(p.lineCount, lines.length);
  // github.com's blob page has a device-width viewport meta; without it a mobile emulation lays out at 980 px and the panel's
  // max-width:600px bottom sheet never applies (found while capturing the usages sheet).
  assert.match(
    p.html,
    /<meta name="viewport" content="width=device-width, initial-scale=1">/,
  );
  assert.match(p.html, /<textarea id="read-only-cursor-text-area"/);
  assert.match(p.html, /<div class="react-code-lines">/);
  const rows = [
    ...p.html.matchAll(/<div id="LC(\d+)" class="([^"]*)">(.*?)<\/div>/g),
  ];
  assert.equal(rows.length, lines.length);
  rows.forEach((m, i) => {
    assert.equal(Number(m[1]), i + 1);
    assert.equal(stripTags(m[3]), lines[i]); // the rendered text is the line (the number lives on the id and the gutter only)
  });
  // The gutter carries the numbers, as on github.com; no row carries data-line-number.
  assert.equal(
    [
      ...p.html.matchAll(
        /<div data-line-number="(\d+)" class="react-line-number/g,
      ),
    ].length,
    lines.length,
  );
  assert.equal(/<div id="LC\d+"[^>]*data-line-number/.test(p.html), false);
  assert.equal(
    p.html.includes("<script>"),
    false,
    "no executing inline script under script-src github.githubassets.com",
  );
  assert.equal((p.html.match(/<script /g) ?? []).length, 1);
  assert.equal(
    /(src|href)="https?:\/\/(?!github\.com)/.test(p.html),
    false,
    "no external sub-resource",
  );
});

test("buildBlobPage: the embedded data satisfies pageHint's route agreement", () => {
  const p = buildBlobPage(SPEC);
  const m = p.html.match(
    /<script type="application\/json" data-target="react-app.embeddedData">(.*?)<\/script>/s,
  );
  const route = JSON.parse(m[1]).payload.codeViewLayoutRoute;
  assert.equal(route.refInfo.currentOid, IDENTITY.sha);
  assert.equal(route.refInfo.name, route.refInfo.currentOid); // SHA route: name === oid
  assert.equal(route.path, "src/main.ts");
});

test("buildBlobPage escapes markup in source and keeps comments classed pl-c", () => {
  const p = buildBlobPage({
    ...SPEC,
    source: 'const s = "<b>&</b>"; // note <x>\n',
  });
  assert.equal(p.html.includes("<b>&</b>"), false);
  assert.match(p.html, /<span class="pl-c">\/\/ note &lt;x&gt;<\/span>/);
  const m = p.html.match(/<div id="LC1" class="[^"]*">(.*?)<\/div>/);
  assert.equal(stripTags(m[1]), 'const s = "<b>&</b>"; // note <x>');
});

test("jsonForScript cannot close the script element", () => {
  assert.equal(
    jsonForScript({ a: "</script><!--" }).includes("</script"),
    false,
  );
  assert.deepEqual(JSON.parse(jsonForScript({ a: "</script> " })), {
    a: "</script> ",
  });
  assert.equal(
    escapeHtml(`<a href="x">'&`),
    "&lt;a href=&quot;x&quot;&gt;&#39;&amp;",
  );
});

test("page response headers carry the GitHub-like CSP, no inline-script allowance", () => {
  const h = Object.fromEntries(
    buildBlobPage(SPEC).headers.map((x) => [x.name, x.value]),
  );
  assert.equal(h["content-security-policy"], GITHUB_CSP);
  assert.match(h["content-type"], /^text\/html/);
  assert.match(GITHUB_CSP, /default-src 'none'/);
  assert.match(GITHUB_CSP, /script-src github\.githubassets\.com(;|$)/);
  assert.doesNotMatch(GITHUB_CSP, /script-src[^;]*'unsafe-inline'/);
});

test("classifyGithubRequest: the blob URL is the page, everything else on github.com is not in the fixture", () => {
  const url = blobUrl(SPEC);
  assert.equal(classifyGithubRequest(url, url), "page");
  assert.equal(classifyGithubRequest(`${url}?plain=1`, url), "not-in-fixture");
  assert.equal(
    classifyGithubRequest("https://github.com/favicon.ico", url),
    "not-in-fixture",
  );
  assert.equal(
    classifyGithubRequest("https://api.github.com/x", url),
    "not-github",
  );
  assert.equal(classifyGithubRequest("http://github.com/x", url), "not-github");
  assert.equal(classifyGithubRequest("::", url), "unparseable");
});

test("isLazyUrl matches the path suffix on any extension host (use_dynamic_url) and nothing else", () => {
  assert.equal(
    isLazyUrl("chrome-extension://abcdefghijklmnopabcdefghijklmnop/lazy.js"),
    true,
  );
  assert.equal(
    isLazyUrl(
      "chrome-extension://11111111-2222-3333-4444-555555555555/lazy.js?x=1#h",
    ),
    true,
  );
  assert.equal(
    isLazyUrl("chrome-extension://abc/content-scripts/lazy.js"),
    true,
  );
  assert.equal(isLazyUrl("chrome-extension://abc/lazy.js.map"), false);
  assert.equal(isLazyUrl("chrome-extension://abc/notlazy.js"), false);
  assert.equal(isLazyUrl("https://github.com/lazy.js"), false);
  assert.equal(isLazyUrl("not a url"), false);
});

const obs = (channel, stage) => ({
  channel,
  stage,
  url: "chrome-extension://x/lazy.js",
});

test("evaluateDormancy: PASS only when a channel that saw the chunk after the intent saw nothing before", () => {
  const ok = evaluateDormancy([obs("network", "post"), obs("script", "post")]);
  assert.equal(ok.status, "PASS");
  assert.deepEqual(ok.provenChannels.sort(), ["network", "script"]);
  assert.equal(
    evaluateDormancy([obs("network", "pre"), obs("network", "post")]).status,
    "FAIL",
  );
  assert.equal(evaluateDormancy([obs("script", "pre")]).status, "FAIL");
});

test("evaluateDormancy: no observation at all is NOT_VERIFIED, never PASS (a blind channel proves nothing)", () => {
  const r = evaluateDormancy([]);
  assert.equal(r.status, "NOT_VERIFIED");
  assert.deepEqual(r.provenChannels, []);
});

test("evaluateDelivery: exactly once per channel, at least one channel", () => {
  assert.equal(evaluateDelivery([obs("network", "post")]).ok, true);
  assert.equal(
    evaluateDelivery([obs("network", "post"), obs("script", "post")]).ok,
    true,
  );
  assert.equal(
    evaluateDelivery([obs("network", "post"), obs("network", "post")]).ok,
    false,
  );
  assert.equal(
    evaluateDelivery([
      obs("network", "post"),
      obs("script", "post"),
      obs("script", "post"),
    ]).ok,
    false,
  );
  assert.equal(evaluateDelivery([]).ok, false);
  assert.equal(evaluateDelivery([obs("network", "pre")]).ok, false); // seen but never after the intent
});

test("pickIsolatedContext finds this extension's isolated world, never the main world or another extension", () => {
  const id = "abcdefghijklmnopabcdefghijklmnop";
  const main = {
    id: 1,
    name: "",
    origin: "https://github.com",
    auxData: { type: "default", isDefault: true },
  };
  const other = {
    id: 2,
    name: "Other",
    origin: "chrome-extension://zzzz",
    auxData: { type: "isolated", isDefault: false },
  };
  const ours = {
    id: 3,
    name: "Codebax in Browser",
    origin: "https://github.com",
    auxData: { type: "isolated", isDefault: false },
  };
  assert.equal(
    pickIsolatedContext([main, other, ours], {
      extensionId: id,
      extensionName: "Codebax in Browser",
    }),
    ours,
  );
  const byOrigin = {
    id: 4,
    name: "x",
    origin: `chrome-extension://${id}`,
    auxData: { type: "isolated" },
  };
  assert.equal(
    pickIsolatedContext([main, byOrigin], {
      extensionId: id,
      extensionName: "n",
    }),
    byOrigin,
  );
  assert.equal(
    pickIsolatedContext([main, other], {
      extensionId: id,
      extensionName: "Codebax in Browser",
    }),
    null,
  );
  assert.equal(
    pickIsolatedContext([], { extensionId: id, extensionName: undefined }),
    null,
  );
});

test("allowedCategory (CIB-99): only the exact fixture tarball GET from the extension's service worker", () => {
  const EXT = "abcdefghijklmnopabcdefghijklmnop";
  const SHA = "1".repeat(40);
  const apiExpect = { owner: "o", repo: "r", repoId: 1, tarballShas: [SHA] };
  const c = {
    handledIds: new Set(),
    lazyHost: null,
    extensionId: EXT,
    apiExpect,
  };
  const ok = {
    url: `https://codeload.github.com/o/r/tar.gz/${SHA}`,
    method: "GET",
    targetType: "service_worker",
    targetUrl: `chrome-extension://${EXT}/background.js`,
  };
  assert.equal(
    allowedCategory(ok, c),
    "extension-service-worker-fixture-tarball-request",
  );
  for (const bad of [
    { ...ok, url: `https://codeload.github.com/o/r/tar.gz/${"2".repeat(40)}` },
    { ...ok, url: `https://codeload.github.com/o/other/tar.gz/${SHA}` },
    { ...ok, url: `https://codeload.github.com/o/r/tar.gz/${SHA}?x=1` },
    { ...ok, url: `https://codeload.github.com:444/o/r/tar.gz/${SHA}` },
    { ...ok, url: `http://codeload.github.com/o/r/tar.gz/${SHA}` },
    { ...ok, url: `https://evil.example/o/r/tar.gz/${SHA}` },
    { ...ok, method: "POST" },
    { ...ok, targetType: "page" },
    { ...ok, targetUrl: "chrome-extension://someoneelse/background.js" },
  ])
    assert.equal(
      allowedCategory(bad, c),
      null,
      bad.url + bad.method + bad.targetType,
    );
  assert.equal(
    allowedCategory(ok, {
      ...c,
      apiExpect: { owner: "o", repo: "r", repoId: 1 },
    }),
    null,
  );
});

test("allowedCategory: harness-answered github.com and the dynamic-host lazy chunk only", () => {
  const handledIds = new Set(["R1"]);
  const lazyHost = "11111111-2222-3333-4444-555555555555";
  const c = { handledIds, lazyHost };
  assert.equal(
    allowedCategory(
      { url: "https://github.com/o/r/blob/x/y", requestId: "R1" },
      c,
    ),
    "github-fixture-fulfilled-by-harness",
  );
  assert.equal(
    allowedCategory(
      { url: "https://github.com/o/r/blob/x/y", requestId: "R2" },
      c,
    ),
    null,
  );
  assert.equal(
    allowedCategory({ url: "https://evil.example/x", requestId: "R1" }, c),
    null,
  );
  assert.equal(
    allowedCategory(
      { url: `chrome-extension://${lazyHost}/lazy.js`, requestId: "R3" },
      c,
    ),
    "extension-dynamic-url-lazy-chunk",
  );
  assert.equal(
    allowedCategory(
      { url: `chrome-extension://${lazyHost}/other.js`, requestId: "R3" },
      c,
    ),
    null,
  );
  assert.equal(
    allowedCategory(
      { url: "chrome-extension://someoneelse/lazy.js", requestId: "R3" },
      c,
    ),
    null,
  );
  assert.equal(
    allowedCategory(
      { url: `chrome-extension://${lazyHost}/lazy.js`, requestId: "R3" },
      { handledIds, lazyHost: null },
    ),
    null,
  );
  assert.equal(allowedCategory({ url: "::", requestId: "R1" }, c), null);
});

test("allowedCategory: only a GET from THIS extension's service worker to api.github.com for the fixture repository", () => {
  const ok = {
    method: "GET",
    targetType: "service_worker",
    targetUrl: "chrome-extension://abc/background.js",
    url: "https://api.github.com/repos/fixture-owner/fixture-repo",
    requestId: "S1",
  };
  const c = {
    handledIds: new Set(),
    lazyHost: null,
    extensionId: "abc",
    apiExpect: { owner: "fixture-owner", repo: "fixture-repo", repoId: 424242 },
  };
  const WHY = "extension-service-worker-fixture-api-request";
  assert.equal(allowedCategory(ok, c), WHY);
  assert.equal(
    allowedCategory(
      {
        ...ok,
        url: "https://api.github.com/repositories/424242/git/matching-refs/heads/main",
      },
      c,
    ),
    WHY,
  );
  for (const bad of [
    { url: "https://api.github.com/repos/other/fixture-repo" },
    { url: "https://api.github.com/repos/fixture-owner/fixture-repo-2" },
    { url: "https://api.github.com/repositories/1/git/ref" },
    { url: "https://api.github.com/user" },
    { url: "https://evil.example/repos/fixture-owner/fixture-repo" },
    { url: "http://api.github.com/repos/fixture-owner/fixture-repo" },
    { url: "https://codeload.github.com/fixture-owner/fixture-repo" },
    { method: "POST" },
    { targetType: "page" },
    { targetUrl: "chrome-extension://other/background.js" },
    { targetUrl: "https://github.com/" },
  ])
    assert.equal(
      allowedCategory({ ...ok, ...bad }, c),
      null,
      JSON.stringify(bad),
    );
  assert.equal(allowedCategory(ok, { ...c, extensionId: null }), null);
  assert.equal(allowedCategory(ok, { ...c, apiExpect: null }), null);
  assert.equal(
    allowedCategory(ok, { handledIds: new Set(), lazyHost: null }),
    null,
  );
});

test("unhandledGithubRequests lists github.com entries the harness did not answer", () => {
  const net = [
    { url: "https://github.com/a", requestId: "R1" },
    { url: "https://github.com/b", requestId: "R9" },
    { url: "http://127.0.0.1:1/x", requestId: "R5" },
  ];
  assert.deepEqual(
    unhandledGithubRequests(net, new Set(["R1"])).map((n) => n.requestId),
    ["R9"],
  );
});

test("small helpers: addedNames, centreOf, violationNamesLazy", () => {
  assert.deepEqual(addedNames(["a", "b"], ["b", "z", "c", "a"]), ["c", "z"]);
  assert.deepEqual(centreOf({ left: 60.4, top: 100, width: 300, height: 20 }), {
    x: 210,
    y: 110,
  });
  assert.equal(
    violationNamesLazy({
      detail: { blockedURI: "chrome-extension://x/lazy.js" },
    }),
    true,
  );
  assert.equal(
    violationNamesLazy({ detail: { text: "Refused to load image" } }),
    false,
  );
});

test("every deferred step names a reason, so a later PR flips a status instead of restructuring", () => {
  const ids = DEFERRED_STEPS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of DEFERRED_STEPS) assert.ok(s.reason.length > 10);
  for (const need of ["live-github-dom-and-csp"]) assert.ok(ids.includes(need));
  // The click, usages and dormancy steps are observed by the phase itself now, so they are no longer deferred.
  for (const gone of [
    "click-navigates-to-exact-commit-url",
    "alt-click-opens-usages",
    "advanced-chunk-not-loaded-until-needed",
  ])
    assert.ok(!ids.includes(gone));
});

const NAV = { owner: IDENTITY.owner, repo: IDENTITY.repo, sha: IDENTITY.sha };
const PREFIX = `https://github.com/${IDENTITY.owner}/${IDENTITY.repo}/blob/${IDENTITY.sha}/`;
const doc = (url, t = 10, resourceType = "Document") => ({
  url,
  kind: "not-in-fixture",
  resourceType,
  t,
});

test("judgeClickNavigation: only a clean same-repository permalink at the displayed commit is exact", () => {
  const r = judgeClickNavigation([doc(`${PREFIX}src/util.ts`)], NAV, 0);
  assert.deepEqual(r, { exact: [`${PREFIX}src/util.ts`], wrong: [] });
});

test("judgeClickNavigation: another commit, repository, branch, query or encoded or dot segment is WRONG", () => {
  const wrong = [
    `https://github.com/${IDENTITY.owner}/${IDENTITY.repo}/blob/main/src/util.ts`,
    `https://github.com/${IDENTITY.owner}/${IDENTITY.repo}/blob/${"f".repeat(40)}/src/util.ts`,
    `https://github.com/other/${IDENTITY.repo}/blob/${IDENTITY.sha}/src/util.ts`,
    `${PREFIX}src/util.ts?raw=1`,
    `${PREFIX}src/%2e%2e/x`,
    `${PREFIX}src%2Futil.ts`,
    `${PREFIX}src//util.ts`,
    `${PREFIX}`,
  ];
  const r = judgeClickNavigation(
    wrong.map((u) => doc(u)),
    NAV,
    0,
  );
  assert.deepEqual(r.exact, []);
  assert.deepEqual(r.wrong, wrong);
});

test("judgeClickNavigation: only document requests after the click count; sub-resources and earlier requests do not", () => {
  const r = judgeClickNavigation(
    [
      doc("https://github.com/favicon.ico", 10, "Image"),
      doc("https://github.com/early", 1),
      {
        url: "https://github.com/x",
        kind: "page",
        resourceType: "Document",
        t: 10,
      },
      doc(`${PREFIX}src/util.ts`, 10),
    ],
    NAV,
    5,
  );
  assert.deepEqual(r, { exact: [`${PREFIX}src/util.ts`], wrong: [] });
});

test("definitionModifier is Meta on a Mac and Ctrl elsewhere, as the extension decides it", () => {
  assert.equal(definitionModifier("MacIntel"), MOD.meta);
  assert.equal(definitionModifier("Linux x86_64"), MOD.ctrl);
  assert.equal(definitionModifier(undefined), MOD.ctrl);
});

test("tokenPointExpression is a closed expression naming the line and the column range, nothing interpolated but numbers", () => {
  const e = tokenPointExpression(4, 6, 3);
  assert.ok(e.includes("#LC4"));
  assert.ok(e.includes("6 >= at") && e.includes("6 + 3 <= at"));
  assert.ok(
    UI_STATE_EXPRESSION.includes("Code navigation: usages") &&
      UI_STATE_EXPRESSION.includes("Code indexing"),
  );
});

test("lazyNetworkRequests counts requests, not events: one requestId reported with the dynamic and the real host is one request", () => {
  const net = [
    {
      seq: 1,
      requestId: "A.1",
      url: "chrome-extension://11111111-2222-3333-4444-555555555555/lazy.js",
    },
    {
      seq: 2,
      requestId: "A.1",
      url: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/lazy.js",
    },
    { seq: 3, requestId: "A.2", url: "https://github.com/x" },
    {
      seq: 4,
      requestId: "A.9",
      url: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/lazy.js",
    },
  ];
  assert.deepEqual(
    lazyNetworkRequests(net).map((n) => n.seq),
    [1, 4],
  ); // a second REQUEST is still counted
});

const sig = (targetType, text) => ({
  targetType,
  channel: "log",
  detail: { text },
});

test("judgeCsp: no signal passes; the declared list is empty today", () => {
  assert.deepEqual(EXPECTED_PAGE_CSP, []);
  assert.equal(judgeCsp([], []).ok, true);
});

test("judgeCsp: an unexpected page-target signal fails even when it does not name lazy.js", () => {
  const r = judgeCsp(
    [sig("page", "Refused to load the image 'https://x/y.png'")],
    [],
  );
  assert.equal(r.ok, false);
  assert.equal(r.unexpectedPage.length, 1);
});

test("judgeCsp: a declared page-target signal passes, an undeclared one still fails", () => {
  const expected = [
    { contains: "y.png", justification: "fixture favicon probe" },
  ];
  assert.equal(
    judgeCsp([sig("page", "Refused to load 'https://x/y.png'")], [], expected)
      .ok,
    true,
  );
  assert.equal(
    judgeCsp([sig("page", "Refused to load 'https://x/z.png'")], [], expected)
      .ok,
    false,
  );
  assert.throws(() => judgeCsp([], [], [{ contains: "y.png" }]));
});

test("judgeCsp: extension-target signals, lazy.js signals and CSP-blocked requests fail even if declared", () => {
  const expected = [
    { contains: "lazy.js", justification: "never valid" },
    { contains: "boom", justification: "x" },
  ];
  assert.equal(
    judgeCsp([sig("service_worker", "boom")], [], expected).ok,
    false,
  );
  assert.equal(
    judgeCsp(
      [sig("page", "blocked chrome-extension://x/lazy.js")],
      [],
      expected,
    ).ok,
    false,
  );
  assert.equal(judgeCsp([], [{ blockedReason: "csp" }]).ok, false);
  assert.equal(judgeCsp([], [{ blockedReason: null }]).ok, true);
});

// CIB-99 negative controls: the replay exemption must never hide a genuine CSP signal of the GitHub phase.
const GH = "github-fixture";
const T0 = 1796629866472.095;
const rec = (phase, text, extra = {}) => ({
  phase,
  targetId: "SW1",
  targetType: "service_worker",
  channel: "log",
  detail: { text },
  entryTimestamp: T0,
  ...extra,
});
const audit = (phase, extra = {}) => ({
  phase,
  targetId: "SW1",
  targetType: "service_worker",
  channel: "audits",
  detail: {
    violatedDirective: "script-src",
    sourceCodeLocation: { scriptId: "14", lineNumber: 0, columnNumber: 16 },
  },
  ...extra,
});
const EVAL_TEXT =
  "Refused to evaluate a string as JavaScript because 'unsafe-eval' is not allowed";
const verdict = (all) => judgeCsp(splitReplayedSignals(all, GH).counted, []);

test("replay: the same entry (target, channel, detail and original timestamp) seen again is set aside and listed, not dropped", () => {
  const all = [rec("controls", EVAL_TEXT), rec(GH, EVAL_TEXT)];
  const r = splitReplayedSignals(all, GH);
  assert.equal(r.counted.length, 0);
  assert.equal(r.replayed.length, 1);
  assert.equal(verdict(all).ok, true);
});

test("replay: an audit issue with the same target and script location is a replay", () => {
  const all = [audit("controls"), audit(GH)];
  assert.equal(splitReplayedSignals(all, GH).replayed.length, 1);
  assert.equal(verdict(all).ok, true);
});

test("NEGATIVE CONTROL: a genuine violation in the github phase FAILS even when its text equals an earlier-phase signal (new timestamp)", () => {
  const all = [
    rec("controls", EVAL_TEXT),
    rec(GH, EVAL_TEXT, { entryTimestamp: T0 + 90_000 }),
  ];
  assert.equal(splitReplayedSignals(all, GH).counted.length, 1);
  assert.equal(verdict(all).ok, false);
});

test("NEGATIVE CONTROL: identical text with NO original timestamp is never set aside", () => {
  const all = [
    rec("controls", EVAL_TEXT),
    rec(GH, EVAL_TEXT, { entryTimestamp: undefined }),
  ];
  assert.equal(verdict(all).ok, false);
});

test("NEGATIVE CONTROL: the same text and timestamp on ANOTHER target (a different worker or page) FAILS", () => {
  const all = [
    rec("controls", EVAL_TEXT),
    rec(GH, EVAL_TEXT, { targetId: "PAGE1", targetType: "page" }),
  ];
  assert.equal(verdict(all).ok, false);
});

test("NEGATIVE CONTROL: an audit issue at a NEW script location, or blocking a new URL, FAILS", () => {
  const moved = audit(GH, {
    detail: {
      violatedDirective: "script-src",
      sourceCodeLocation: { scriptId: "31", lineNumber: 7, columnNumber: 2 },
    },
  });
  assert.equal(verdict([audit("controls"), moved]).ok, false);
  const other = audit(GH, {
    detail: {
      blockedURL: "https://evil.example/x.js",
      violatedDirective: "connect-src",
    },
  });
  assert.equal(verdict([audit("controls"), other]).ok, false);
});

test("NEGATIVE CONTROL: a signal with no earlier counterpart at all, and a blocked request or DOM event even if repeated, FAIL", () => {
  assert.equal(
    verdict([rec(GH, "Refused to load the script 'https://evil.example/x.js'")])
      .ok,
    false,
  );
  const dom = (phase) => ({
    phase,
    targetId: "P",
    targetType: "page",
    channel: "dom-securitypolicyviolation",
    detail: { x: 1 },
  });
  assert.equal(
    splitReplayedSignals([dom("controls"), dom(GH)], GH).counted.length,
    1,
  );
});

test("NEGATIVE CONTROL: a genuine violation naming lazy.js FAILS beside a legitimate replay", () => {
  const all = [
    rec("controls", EVAL_TEXT),
    rec(GH, EVAL_TEXT),
    rec(GH, "Refused to load chrome-extension://abc/lazy.js", {
      targetId: "PAGE1",
      targetType: "page",
      entryTimestamp: T0 + 5,
    }),
  ];
  const r = verdict(all);
  assert.equal(r.ok, false);
  assert.equal(r.lazyNamed.length, 1);
});

test("fixtureApiAnswer: only the worker's GETs for the fixture repository and the two known commits", () => {
  const spec = {
    owner: "fixture-owner",
    repo: "fixture-repo",
    repoId: 424242,
    shas: [IDENTITY.sha, OTHER_SHA],
  };
  const get = (u) => fixtureApiAnswer("GET", u, spec);
  const api = "https://api.github.com";
  assert.deepEqual(get(`${api}/repos/fixture-owner/fixture-repo`)?.body, {
    id: 424242,
    full_name: "fixture-owner/fixture-repo",
  });
  for (const kind of ["heads", "tags"])
    assert.deepEqual(
      get(
        `${api}/repositories/424242/git/matching-refs/${kind}/${IDENTITY.sha}?per_page=100`,
      ),
      {
        status: 200,
        body: [],
      },
    );
  assert.deepEqual(
    get(`${api}/repositories/424242/git/commits/${IDENTITY.sha}`),
    {
      status: 200,
      body: { sha: IDENTITY.sha },
    },
  );
  assert.deepEqual(get(`${api}/repositories/424242/git/commits/${OTHER_SHA}`), {
    status: 200,
    body: { sha: OTHER_SHA },
  });
  assert.equal(
    get(`${api}/repositories/424242/git/commits/${"c".repeat(40)}`)?.status,
    404,
  );
  for (const bad of [
    `${api}/repos/other/fixture-repo`,
    `${api}/repos/fixture-owner/other`,
    `${api}/repositories/1/git/commits/${IDENTITY.sha}`,
    `${api}/repositories/424242/git/matching-refs/heads/main`,
    `${api}/repositories/424242/git/matching-refs/heads/${"c".repeat(40)}`,
    `${api}/repositories/424242/git/trees/${IDENTITY.sha}`,
    `${api}/repositories/424242/git/commits/${IDENTITY.sha}/extra`,
    `${api}/user`,
    `http://api.github.com/repos/fixture-owner/fixture-repo`,
    `https://api.github.com:444/repos/fixture-owner/fixture-repo`,
    `https://codeload.github.com/fixture-owner/fixture-repo`,
    `https://evil.example/repos/fixture-owner/fixture-repo`,
    "::",
  ])
    assert.equal(get(bad), null, bad);
  assert.equal(
    fixtureApiAnswer("POST", `${api}/repos/fixture-owner/fixture-repo`, spec),
    null,
  );
  assert.notEqual(OTHER_SHA, IDENTITY.sha);
});

test("judgeClickNavigation with an exact list: a clean permalink that is not one of the expected URLs is WRONG too", () => {
  const want = `${PREFIX}src/util.ts`;
  const r = judgeClickNavigation(
    [doc(want), doc(`${PREFIX}src/other.ts`)],
    NAV,
    0,
    [want],
  );
  assert.deepEqual(r, { exact: [want], wrong: [`${PREFIX}src/other.ts`] });
  // an empty list is a control that must not navigate at all
  assert.deepEqual(judgeClickNavigation([doc(want)], NAV, 0, []), {
    exact: [],
    wrong: [want],
  });
  // no list keeps the earlier meaning: any clean permalink at the displayed commit is exact
  assert.deepEqual(judgeClickNavigation([doc(want)], NAV, 0), {
    exact: [want],
    wrong: [],
  });
});

// DRIFT GUARD: the harness fixture's row markup must be the live sample recorded in apps/extension/tests/fixtures/github/
// blob-live-hydrated.html (observed on github.com, logged out, 2026-12-06): same tag, id pattern, class list and attribute NAMES for the
// row, the gutter cell and the region. If either side changes alone this test fails, so the hosted real-Chrome run cannot silently go
// back to testing an invented DOM.
const SAMPLE = new URL(
  "../../apps/extension/tests/fixtures/github/blob-live-hydrated.html",
  import.meta.url,
);
const firstTag = (html, re) => {
  const m = re.exec(html);
  assert.ok(m, `no element matches ${re}`);
  const tag = /^<(\w+)([^>]*)>/.exec(m[0]);
  const attrs = [...tag[2].matchAll(/\s([\w-]+)="([^"]*)"/g)];
  return {
    tag: tag[1],
    attrNames: attrs.map((a) => a[1]).sort(),
    classes: (attrs.find((a) => a[1] === "class")?.[2] ?? "")
      .split(/\s+/)
      .sort(),
  };
};
const signature = (html) => ({
  row: firstTag(html, /<div id="LC1"[^>]*>/),
  gutter: firstTag(html, /<div data-line-number="1"[^>]*>/),
  gutterColumn: firstTag(html, /<div class="react-line-numbers"[^>]*>/),
  region: firstTag(html, /<div class="react-code-lines"[^>]*>/),
});

test("the harness fixture page's row, gutter and region markup equals the recorded live sample (drift guard)", async () => {
  const fs = await import("node:fs");
  const sample = fs.readFileSync(SAMPLE, "utf8");
  const page = buildBlobPage(SPEC).html;
  assert.deepEqual(signature(page), signature(sample));
  assert.deepEqual(signature(sample).row.attrNames, ["class", "id"]); // the live row: id and class only
});

test("the drift guard fails when the fixture row regains data-line-number or loses a live class", () => {
  const page = buildBlobPage(SPEC).html;
  const sample = signature(page);
  const withAttr = page.replace(
    '<div id="LC1" class=',
    '<div id="LC1" data-line-number="1" class=',
  );
  assert.notDeepEqual(signature(withAttr), sample);
  const noClass = page.replace(
    "react-code-line-contents-no-virtualization ",
    "",
  );
  assert.notDeepEqual(signature(noClass), sample);
});

test("buildBlobPage: the cursor textarea overlays the code and holds the file text, as on live github.com (CIB-85)", () => {
  const p = buildBlobPage(SPEC);
  const m =
    /<textarea id="read-only-cursor-text-area"[^>]*>([\s\S]*?)<\/textarea>/.exec(
      p.html,
    );
  assert.ok(m, "textarea present");
  // The HTML parser drops one leading newline; the page sends one so the value is exactly the file text.
  const fromHtml = (s) =>
    s
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
  assert.equal(fromHtml(m[1]).slice(1), p.lines.join("\n"));
  const css = /#read-only-cursor-text-area\{([^}]*)\}/.exec(p.html)?.[1] ?? "";
  assert.match(css, /position:absolute/);
  assert.match(css, /z-index:1/);
  assert.match(css, /pointer-events:auto/);
  assert.doesNotMatch(
    css,
    /-9999px/,
    "not parked off-screen: a parked textarea hides the live hit-test defect",
  );
});

test("closedNoticeFromTree reads text and buttons of a closed root under a BODY child DIV only", async () => {
  const { closedNoticeFromTree } = await import("./ghLib.mjs");
  const t = (v) => ({ nodeType: 3, nodeName: "#text", nodeValue: v });
  const btn = (id, l) => ({ nodeName: "BUTTON", nodeId: id, children: [t(l)] });
  const root = (type, parent = "DIV") => ({
    nodeName: "#document",
    children: [
      {
        nodeName: "BODY",
        children: [
          {
            nodeName: parent,
            shadowRoots: [
              {
                shadowRootType: type,
                nodeName: "#document-fragment",
                children: [
                  { nodeName: "STYLE", children: [t("x{}")] },
                  {
                    nodeName: "DIV",
                    children: [
                      { nodeName: "SPAN", children: [t("Label")] },
                      btn(7, "Open"),
                      btn(8, "Dismiss"),
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  assert.deepEqual(closedNoticeFromTree(root("closed")), {
    text: "LabelOpenDismiss",
    buttons: [
      { nodeId: 7, label: "Open" },
      { nodeId: 8, label: "Dismiss" },
    ],
  });
  assert.deepEqual(closedNoticeFromTree(root("open")), {
    text: "",
    buttons: [],
  });
  assert.deepEqual(closedNoticeFromTree(root("closed", "SECTION")), {
    text: "",
    buttons: [],
  });
  assert.deepEqual(closedNoticeFromTree(null), { text: "", buttons: [] });
});

test("allowedCategory (CIB-25): a redirect to another repository id is allowed only for the listed id and only for matching-refs reads", () => {
  const EXT = "abcdefghijklmnopabcdefghijklmnop";
  const base = {
    method: "GET",
    targetType: "service_worker",
    targetUrl: `chrome-extension://${EXT}/background.js`,
  };
  const mk = (path) => ({ ...base, url: `https://api.github.com${path}` });
  const c = {
    handledIds: new Set(),
    lazyHost: null,
    extensionId: EXT,
    apiExpect: { owner: "o", repo: "r", repoId: 1, redirectRepoIds: [9] },
  };
  assert.equal(
    allowedCategory(mk("/repositories/9/git/matching-refs/heads/main"), c),
    "extension-service-worker-fixture-api-request",
  );
  for (const bad of [
    "/repositories/10/git/matching-refs/heads/main",
    "/repositories/9",
    "/repositories/9/contents/x",
    "/repositories/99/git/matching-refs/heads/main",
    "/user",
  ])
    assert.equal(allowedCategory(mk(bad), c), null, bad);
  assert.equal(
    allowedCategory(mk("/repositories/9/git/matching-refs/heads/main"), {
      ...c,
      apiExpect: { ...c.apiExpect, redirectRepoIds: [] },
    }),
    null,
  );
  assert.equal(
    allowedCategory(mk("/repositories/9/git/matching-refs/heads/main"), {
      ...c,
      apiExpect: { owner: "o", repo: "r", repoId: 1 },
    }),
    null,
  );
  assert.equal(
    allowedCategory(
      { ...mk("/repositories/9/git/matching-refs/heads/main"), method: "POST" },
      c,
    ),
    null,
  );
});
