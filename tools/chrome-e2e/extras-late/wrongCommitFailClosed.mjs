// Wrong-commit navigation must fail closed (CIB-25, release-blocking), in real Chrome on the github.com fixture, for the three cases the
// earlier scenario (N2: the same file at another commit) does not cover. The page is a BRANCH URL (blob/main/src/main.ts) whose embedded
// data names the indexed commit, so the service worker must read the branch tip and compare it with what the page shows:
//   control      tip == displayed commit: the Alt-click shows usages rows (otherwise nothing below is judged: NOT_VERIFIED, never PASS)
//   moved tip    the branch tip moved after indexing (tip is another commit): refuse, no rows, no navigation
//   forged hint  the page's embedded commit is rewritten in the DOM after load (tip unchanged): refuse, no rows, no navigation
//   redirect     the tip read is answered by a redirect to a different API path (a rename or another repository): refuse, no rows,
//                no navigation. The redirect target stays under the fixture repository's API prefix so the harness's egress classifier
//                still accepts it
//   other repo   the tip read is answered by a redirect to ANOTHER repository id (REDIRECT_REPO_ID), whose answer looks valid (the
//                indexed commit): refuse, no rows, no navigation (the final pathname must equal the requested one, #372). The harness's egress
//                classifier allows exactly that one id's matching-refs reads (apiExpect.redirectRepoIds) and the harness answers them.
// Nothing leaves the machine: the page and the API answers are the harness's own (Fetch interception).

import { FILES, locate, PARTIAL_IDENTITY } from "../fixture.mjs";
import {
  buildBlobPage,
  judgeClickNavigation,
  MOD,
  OTHER_SHA,
  REDIRECT_REPO_ID,
  tokenPointExpression,
} from "../ghLib.mjs";

/**
 * Pure verdict of one case. `kind` is "control" or a negative case. Every field is a must-happen; a missing observation fails.
 * Returns { ok, problems }.
 */
export function judgeWrongCommitCase(kind, o) {
  const problems = [];
  if (kind === "control") {
    if (!(o.rows >= 1)) problems.push(`the control showed ${o.rows} usages row(s), expected at least 1`);
    return { ok: problems.length === 0, problems };
  }
  if (o.rows !== 0) problems.push(`${o.rows} usages row(s) were shown, expected none`);
  if (o.navigations !== 0) problems.push(`the definition click navigated ${o.navigations} time(s), expected 0`);
  if (o.tokenFound !== true) problems.push("the token to click was not found (nothing was exercised)");
  if (kind === "moved-tip" || kind === "forged-hint")
    if (o.staleChip !== true) problems.push("the stale chip was not shown");
  return { ok: problems.length === 0, problems };
}

/** The cases run only when the control held: a failed control means the page, hint and tip plumbing is not shown to work. */
export function judgeControlGate(control) {
  return control.ok ? { run: true } : { run: false, why: control.problems.join("; ") };
}

/** The negative cases, in run order. The report judge (../wrongCommitReport.mjs) requires exactly these; runCases refuses to run a different list. */
export const CASE_IDS = ["moved-tip", "forged-hint", "redirected-tip-read", "redirected-to-other-repo-id"];

const BRANCH = "main";

/** A branch-URL blob page: the fixture's own page, with the embedded ref named `main` (what GitHub embeds for a branch view). */
export function branchPage({ owner, repo, sha, path, source }) {
  const base = buildBlobPage({ owner, repo, sha, path, source });
  const html = base.html.replace(`"name":"${sha}"`, `"name":"${BRANCH}"`);
  if (html === base.html) throw new Error("branchPage: the embedded ref name was not found");
  return {
    ...base,
    html,
    url: `https://github.com/${owner}/${repo}/blob/${BRANCH}/${path}`,
  };
}

/** Registers the extra page and the API override for the cases, and ALWAYS removes them again (early return, throw or timeout). */
export async function run(env) {
  const pagesBefore = new Set(env.extraPages.keys());
  try {
    await runCases(env);
  } finally {
    env.apiOverride.fn = null;
    for (const url of [...env.extraPages.keys()]) if (!pagesBefore.has(url)) env.extraPages.delete(url);
  }
}

/** The API answers of one case: `state.tip` is the branch tip, `state.redirect` is false, true (same repository by name) or "other-repo". */
export function makeTipOverride(state, identity) {
  const heads = `/repositories/${identity.repoId}/git/matching-refs/heads/${BRANCH}`;
  const byName = `/repos/${identity.owner}/${identity.repo}/git/matching-refs/heads/${BRANCH}`;
  const otherRepoHeads = `/repositories/${REDIRECT_REPO_ID}/git/matching-refs/heads/${BRANCH}`;
  const head = (sha) => [{ ref: `refs/heads/${BRANCH}`, object: { sha } }];
  return (method, url) => {
    if (method !== "GET") return null;
    const u = new URL(url);
    if (u.hostname !== "api.github.com") return null;
    if (u.pathname === heads)
      return state.redirect
        ? {
            status: 301,
            body: {},
            headers: [
              {
                name: "location",
                value: `https://api.github.com${state.redirect === "other-repo" ? otherRepoHeads : byName}${u.search}`,
              },
            ],
          }
        : { status: 200, body: head(state.tip) };
    if (u.pathname === otherRepoHeads) return { status: 200, body: head(identity.sha) }; // another repository's valid-looking tip
    if (u.pathname === byName) return { status: 200, body: head(identity.sha) }; // what a followed redirect would answer: a valid-looking tip
    if (u.pathname === `/repositories/${identity.repoId}/git/matching-refs/tags/${BRANCH}`)
      return { status: 200, body: [] };
    return null;
  };
}

async function runCases(env) {
  const { cdp, pageSession, sleep, waitFor, now, evalPage, press, uiState, domPanel, assertion, step, evidence } = env;
  const { handled, extraPages, apiOverride, identity, line, fixtureFile } = env;
  const page = branchPage({
    ...identity,
    path: fixtureFile,
    source: FILES[fixtureFile],
  });
  extraPages.set(page.url, page);
  const col = locate(fixtureFile, line, "add");
  const state = { tip: identity.sha, redirect: false };
  apiOverride.fn = makeTipOverride(state, identity);
  const moveTo = (x, y, modifiers) =>
    cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, modifiers }, pageSession, 20_000);
  const key = (type) =>
    cdp.send(
      "Input.dispatchKeyEvent",
      { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
      pageSession,
      20_000,
    );
  const load = async () => {
    await cdp.send("Page.navigate", { url: page.url }, pageSession, 20_000);
    await waitFor(
      "the branch page",
      async () =>
        (await evalPage(`location.href === ${JSON.stringify(page.url)} && document.readyState === "complete"`).catch(
          () => false,
        )) === true
          ? true
          : null,
      30_000,
    );
    await sleep(2000);
    await moveTo(20, 20, MOD.alt);
    await sleep(300);
    const at = await evalPage(
      `(() => { const r = document.querySelector('.react-code-lines #LC${line}').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 }; })()`,
    );
    await moveTo(at.x, at.y, MOD.alt);
    await sleep(3000);
  };
  // One case on a FRESH document (no shard or hint held from an earlier case): Alt-click rows, then a definition click's navigations.
  const exercise = async (mutate, { waitRows }) => {
    await load();
    if (mutate) await evalPage(mutate);
    const token = await evalPage(tokenPointExpression(line, col, 3)).catch(() => null);
    if (token !== null) await press(token, MOD.alt);
    if (waitRows)
      await waitFor("usages rows", async () => ((await domPanel()).rowIds.length > 0 ? true : null), 12_000).catch(
        () => null,
      );
    else await sleep(3500);
    const rows = (await domPanel()).rowIds.length;
    const ui = await uiState().catch(() => null);
    await key("keyDown");
    await key("keyUp");
    await sleep(300);
    const t0 = now();
    if (token !== null) await press(token, env.defMod);
    await sleep(3000);
    const nav = judgeClickNavigation(handled, identity, t0, []);
    const otherDocs = handled.filter((h) => h.t >= t0 && h.resourceType === "Document").length;
    return {
      rows,
      staleChip: ui?.stale === true,
      tokenFound: token !== null,
      navigations: nav.exact.length + nav.wrong.length + otherDocs,
      ui,
    };
  };

  const forge = `(() => { const el = document.querySelector('script[data-target="react-app.embeddedData"]'); const d = JSON.parse(el.textContent); d.payload.codeViewLayoutRoute.refInfo.currentOid = ${JSON.stringify(OTHER_SHA)}; el.textContent = JSON.stringify(d); return true; })()`;
  const cases = [
    ["moved-tip", { tip: PARTIAL_IDENTITY.sha, redirect: false }, null],
    ["forged-hint", { tip: identity.sha, redirect: false }, forge],
    ["redirected-tip-read", { tip: identity.sha, redirect: true }, null],
    ["redirected-to-other-repo-id", { tip: identity.sha, redirect: "other-repo" }, null],
  ];
  if (JSON.stringify(cases.map((c) => c[0])) !== JSON.stringify(CASE_IDS))
    throw new Error("the wrong-commit case list differs from CASE_IDS");

  state.tip = identity.sha;
  const control = await exercise(null, { waitRows: true });
  const gate = judgeControlGate(judgeWrongCommitCase("control", control));
  evidence.informational.wrongCommit = { control, cases: {} };
  if (!gate.run) {
    const why = `control not met (${gate.why}); nothing below was judged`;
    for (const [id] of cases) step(`wrong-commit-${id}-fails-closed`, "NOT_VERIFIED", why);
    return;
  }
  for (const [id, setup, mutate] of cases) {
    Object.assign(state, setup);
    const o = await exercise(mutate, { waitRows: false });
    const verdict = judgeWrongCommitCase(id, o);
    evidence.informational.wrongCommit.cases[id] = o;
    assertion(`wrong-commit-${id}-fails-closed`, verdict.ok, {
      verdict,
      observed: o,
    });
    step(
      `wrong-commit-${id}-fails-closed`,
      verdict.ok ? "PASS" : "FAIL",
      verdict.ok
        ? "no usages rows, no navigation, fixture page and API in real Chrome (not github.com)"
        : verdict.problems.join("; "),
    );
  }
}
