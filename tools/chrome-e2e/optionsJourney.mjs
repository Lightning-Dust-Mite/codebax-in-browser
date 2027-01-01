// Pure judges of the options-page journey (CIB-226), run by optionsJourneyRun.mjs in a real installed Chrome. No I/O: optionsJourney.test.mjs
// covers every judge offline, including a failing control for each. A judge returns rows `{id, result, detail}` (the shape of run.mjs rows).

export const PLANNED = [
  "page-opened",
  "build-revision-line",
  "lists-both-repositories",
  "latest-line-per-repository",
  "clear-buttons-named-per-repository",
  "index-job-panel-reads-the-worker",
  "index-stats-panel-reads-the-worker",
  "open-makes-no-network-request",
  "open-starts-no-indexing",
  "clear-all-asks-in-page-without-dialog",
  "clear-one-keeps-the-other",
  "restart-keeps-b-and-not-a",
  "proof-key-persists-across-restart",
];

export const PAGE_TITLE = "RefWing index storage";
export const REPO_A = 7001;
export const REPO_B = 7002;

const row = (id, ok, detail) => ({ id, result: ok ? "PASS" : "FAIL", detail });
const heading = (repoId) => `Repository ${repoId}`;
const clearLabel = (repoId) => `Clear Repository ${repoId}`;
const sectionOf = (snap, repoId) => snap?.sections?.find((s) => s.heading === heading(repoId));
// Only repository sections count: the page also has the "Index job" section (CIB-227).
const headings = (snap) =>
  (snap?.sections ?? [])
    .map((s) => s.heading)
    .filter((h) => /^Repository \d+$/.test(h ?? ""))
    .sort();

/** A stored millisecond timestamp as the UTC day the page prints, taken from the stored record (never from the runner's clock). */
export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/** `Latest indexed: <sha7> · <language> · indexed <day> · last used <day>` -> its parts, or null for any other text. */
export function parseLatestLine(text) {
  const m = /^Latest indexed: ([0-9a-f]{7}) · (\S+) · indexed (\S+) · last used (\S+)$/.exec(String(text ?? ""));
  return m === null ? null : { sha7: m[1], language: m[2], indexed: m[3], lastUsed: m[4] };
}

/** What the page must print for a seeded repository, derived from the stored manifest record (null when the store has no such record). */
export function expectedLatest(records, repoId, sha) {
  const rec = (records ?? []).find((r) => r.repoId === repoId && r.sha === sha);
  if (rec === undefined) return null;
  return {
    repoId,
    sha7: sha.slice(0, 7),
    language: "TypeScript",
    indexed: dayOf(rec.createdAt),
    lastUsed: dayOf(rec.lastUsed),
  };
}

const latestProblem = (snap, exp) => {
  const s = sectionOf(snap, exp.repoId);
  if (s === undefined) return `${heading(exp.repoId)} is not listed`;
  const got = parseLatestLine(s.latest);
  if (got === null) return `${heading(exp.repoId)}: no well-formed latest line (${JSON.stringify(s.latest)})`;
  for (const k of ["sha7", "language", "indexed", "lastUsed"])
    if (got[k] !== exp[k]) return `${heading(exp.repoId)}: ${k} is ${got[k]}, expected ${exp[k]}`;
  return null;
};

/** The page's own title, in every launch it was opened in. */
export function judgeOpened(snaps) {
  const bad = snaps.filter((s) => s?.title !== PAGE_TITLE || s?.h1 !== PAGE_TITLE);
  return row("page-opened", snaps.length > 0 && bad.length === 0, {
    launches: snaps.length,
    titles: snaps.map((s) => s?.title ?? null),
  });
}

/**
 * CIB-45: the page's build line. `snaps[i].build` is the text of the `#build-revision` element, or null when the page has none (the default
 * build renders nothing). PASS when every launch shows the same well-formed `Build <12 hex>` or every launch shows none; the revisions are
 * recorded so eval-build's verify can compare them with the revision it stamped (absent there is NOT_VERIFIED, not PASS).
 */
export function judgeBuildRevision(snaps) {
  const revisions = snaps.map((s) => {
    const m = /^Build ([0-9a-f]{12})$/.exec(String(s?.build ?? ""));
    return m === null ? null : m[1];
  });
  const malformed = snaps.filter((s, i) => s?.build != null && revisions[i] === null).length;
  const same = revisions.every((r) => r === revisions[0]);
  return row("build-revision-line", snaps.length > 0 && malformed === 0 && same, { revisions, malformed });
}

/** First launch, both repositories seeded: both listed, each with its latest line and its own named clear button. */
export function judgeInventory(snap, expected) {
  const want = expected.map((e) => heading(e.repoId)).sort();
  const got = headings(snap);
  const problems = expected.map((e) => latestProblem(snap, e)).filter((p) => p !== null);
  const unnamed = expected
    .filter((e) => sectionOf(snap, e.repoId)?.clearLabel !== clearLabel(e.repoId))
    .map((e) => e.repoId);
  return [
    row("lists-both-repositories", JSON.stringify(got) === JSON.stringify(want), { listed: got, expected: want }),
    row(
      "latest-line-per-repository",
      problems.length === 0,
      problems.length === 0 ? snap.sections.map((s) => s.latest) : problems,
    ),
    row("clear-buttons-named-per-repository", unnamed.length === 0, { unnamed }),
  ];
}

/**
 * CIB-227: the page asked the worker for the current job and got an answer. With nothing indexing the worker answers "no job" and the
 * panel says `State: unknown` without the read-failure line; a failed read (the worker refused the page as a sender, or did not answer)
 * adds "could not be read". This is the installed-browser proof that the sender check accepts the real options page.
 */
export function judgeJobPanel(snap) {
  const lines = snap?.job ?? null;
  const ok =
    Array.isArray(lines) &&
    lines.some((l) => /^State: [a-z]+$/.test(l)) &&
    !lines.some((l) => /could not be read/.test(l));
  return row("index-job-panel-reads-the-worker", ok, { lines });
}

/**
 * CIB-230: the page asked the worker for its cache counters and got an answer. A fresh or quiet worker has counted nothing, so the panel
 * shows the hits, misses and evictions lines and "Hit rate: no samples" (or a real rate after use); a failed read replaces them with
 * "could not be read". The counts themselves are not asserted: this row proves the sender check accepts the real options page for the
 * new kinds, not any cache behaviour.
 */
export function judgeStatsPanel(snap) {
  const lines = snap?.stats ?? null;
  const ok =
    Array.isArray(lines) &&
    lines.some((l) => /^Cache hits: \d+$/.test(l)) &&
    lines.some((l) => /^Cache misses: \d+$/.test(l)) &&
    lines.some((l) => /^Evictions: \d+$/.test(l)) &&
    lines.some((l) => /^Hit rate: (?:no samples|\d+(?:\.\d)?%)$/.test(l)) &&
    !lines.some((l) => /could not be read/.test(l));
  return row("index-stats-panel-reads-the-worker", ok, { lines });
}

const ofLaunch = (list, launch) => list.filter((r) => r.launch === launch);

/**
 * `requests` are the recorded requests of ALL launches (each tagged with its `launch`), from the first byte of the recording; `opens` one
 * entry per launch: offscreen creations and contexts around the open and the store fingerprint before and after it (null when the service
 * worker was not running to ask: that launch is then unmeasured, and launch 1 must be measured).
 */
export function judgeQuiet({ requests, launches, opens }) {
  // The headed browser's own WebUI (omnibox popup, tab strip) loads chrome:// resources on a target that is neither the extension nor a
  // tab (context "other"); lib.mjs classifyUrl accepts the same on a browser_ui target. A chrome:// request from any other context
  // (the extension page, a tab, the service worker) still counts as outside.
  const isBrowserUi = (r) => r.context === "other" && /^chrome(-untrusted)?:\/\//.test(r.url);
  const outside = requests.filter((r) => r.local !== true && !isBrowserUi(r));
  const vacuous = [];
  for (let l = 1; l <= launches; l++) {
    const seen = ofLaunch(requests, l).some(
      (r) =>
        r.local === true && r.context === "extension_page" && r.type === "Document" && /\/options\.html$/.test(r.url),
    );
    if (!seen) vacuous.push(l);
  }
  const net = row("open-makes-no-network-request", outside.length === 0 && vacuous.length === 0, {
    nonLocal: outside.slice(0, 5).map((r) => `${r.context} ${r.method} ${r.url}`),
    launchesWithoutTheOptionsRequest: vacuous,
    total: requests.length,
  });
  const measured = opens.filter((o) => o?.createsBefore !== null && o?.createsBefore !== undefined);
  const problems = [];
  if (!measured.some((o) => o.launch === 1)) problems.push("launch 1 was not measured");
  for (const o of measured) {
    if (o.createsAfter - o.createsBefore !== 0)
      problems.push(`launch ${o.launch}: offscreen document created ${o.createsAfter - o.createsBefore}x`);
    if (o.contexts !== 0) problems.push(`launch ${o.launch}: ${o.contexts} offscreen context(s) after the open`);
    if (o.fpBefore?.sha256 !== o.fpAfter?.sha256 || o.fpBefore?.count !== o.fpAfter?.count)
      problems.push(`launch ${o.launch}: the store changed during the open`);
  }
  return [
    net,
    row("open-starts-no-indexing", problems.length === 0, {
      problems,
      measuredLaunches: measured.map((o) => o.launch),
    }),
  ];
}

/** Clear all asked in the page: confirm + cancel + alert, no browser dialog; Cancel changes nothing. Never clicks Confirm. */
export function judgeConfirmAll({ confirm, afterCancel, dialogs, entryCount }) {
  const has = (snap, text) => (snap?.buttons ?? []).some((b) => b.text === text);
  const problems = [];
  if (!has(confirm, "Confirm clear all")) problems.push("no Confirm clear all button");
  if (!has(confirm, "Cancel")) problems.push("no Cancel button");
  if (!(confirm?.alerts ?? []).some((a) => a.startsWith(`Clear all ${entryCount} stored snapshots?`)))
    problems.push("no in-page alert asking");
  if (dialogs.length > 0) problems.push(`${dialogs.length} browser dialog(s)`);
  if (has(afterCancel, "Confirm clear all")) problems.push("confirmation still shown after Cancel");
  if (headings(afterCancel).length !== 2)
    problems.push(`after Cancel ${headings(afterCancel).length} repositories are listed, expected 2`);
  return row("clear-all-asks-in-page-without-dialog", problems.length === 0, { problems, dialogs: dialogs.length });
}

/** After 'Clear Repository 7001': A is gone, B is still listed with its own latest line. */
export function judgeClearOne({ after, expectedB }) {
  const problems = [];
  if (sectionOf(after, REPO_A) !== undefined) problems.push(`${heading(REPO_A)} is still listed`);
  const b = latestProblem(after, expectedB);
  if (b !== null) problems.push(b);
  if (headings(after).length !== 1) problems.push(`${headings(after).length} repositories listed, expected 1`);
  return row("clear-one-keeps-the-other", problems.length === 0, { problems, listed: headings(after) });
}

/** After a graceful browser restart on the same profile. */
export function judgeRestart({ after, expectedB }) {
  const problems = [];
  if (sectionOf(after, REPO_A) !== undefined) problems.push(`${heading(REPO_A)} is listed again`);
  const b = latestProblem(after, expectedB);
  if (b !== null) problems.push(b);
  return row("restart-keeps-b-and-not-a", problems.length === 0, { problems, listed: headings(after) });
}

/**
 * CIB-228 platform check: a non-extractable ECDSA P-256 key stored in IndexedDB survives a graceful browser restart and is usable, with the
 * same public key, from BOTH the options page and the extension service worker. `pre` is the evidence taken before the restart; `page` and
 * `sw` after it (null = the context could not be evaluated). Every field must be exactly `true` / the same string: missing data is a FAIL.
 */
export function judgeProofKeyPersists({ pre, page, sw }) {
  const problems = [];
  const b64u = (v, n) => typeof v === "string" && new RegExp(`^[A-Za-z0-9_-]{${n}}$`).test(v);
  if (pre?.stored !== true) problems.push("pre-restart: the key pair was not stored");
  if (pre?.privateExtractable !== false) problems.push("pre-restart: the private key was extractable or unreported");
  if (!b64u(pre?.pub, 87)) problems.push("pre-restart: no 87-char public key");
  if (!b64u(pre?.sig, 86)) problems.push("pre-restart: no 86-char signature");
  for (const [name, ctx] of [
    ["options page", page],
    ["service worker", sw],
  ]) {
    if (ctx === null || ctx === undefined) {
      problems.push(`${name}: could not be evaluated`);
      continue;
    }
    if (ctx.found !== true) problems.push(`${name}: the stored key pair was not found`);
    if (ctx.privateExtractable !== false) problems.push(`${name}: the private key is extractable or unreported`);
    if (!b64u(ctx.pub, 87) || ctx.pub !== pre?.pub) problems.push(`${name}: not the same public key`);
    if (ctx.newSigVerifies !== true) problems.push(`${name}: a new signature does not verify`);
    if (ctx.oldSigVerifies !== true) problems.push(`${name}: the pre-restart signature does not verify`);
  }
  if (sw?.deleted !== true) problems.push("the test database was not deleted");
  return row("proof-key-persists-across-restart", problems.length === 0, { problems });
}

/** The verdict is PASS only when every planned id has a PASS row and the driver met no error; a missing planned id is a FAIL row. */
export function buildReport({ rows, errors = [], informational = {}, notVerified = [] }) {
  const all = [...rows];
  for (const id of PLANNED) if (!all.some((r) => r.id === id)) all.push(row(id, false, "never judged"));
  const failed = all.filter((r) => r.result !== "PASS").map((r) => r.id);
  return {
    schema: 1,
    verdict: failed.length === 0 && errors.length === 0 ? "PASS" : "FAIL",
    rows: all,
    failed,
    errors,
    informational,
    notVerified,
  };
}
