// The Python user journey of the hosted harness (CIB-103, Golden G1 for Python). EXPERIMENTAL Python: no accuracy or support claim.
// It runs inside the github fixture phase (ghPhase.mjs) only when PY_VERIFY=1, the only harness run whose build routes Python (a developer
// build made with the CI-built engine). It is the same journey as the TypeScript index flows (ghPhase indexFlow), on a `.py` blob page:
// the unindexed offer, the idle indexing view and its Dismiss or Escape, a REAL index job (the worker downloads this harness's tarball and
// the real Python worker analyses it), the finished view and its Dismiss or Escape, then the very next definition gesture on the same
// document. Everything here is OBSERVATION: no harness assertion is added (the harness verdict is also the Python engine lane's gate), and
// the golden judge (golden/pyJourney.mjs) compares the trace with the hand-written literals of golden/scenarios.mjs.
// Tooling only; it imports nothing from the extension.

import { IDENTITY } from "./fixture.mjs";
import { buildBlobPage, centreOf, tokenPointExpression } from "./ghLib.mjs";
import { createProgressSampler, createTarballHold } from "./indexProgress.mjs";
import { locate, PY_FILES } from "./pyFixture.mjs";
import { tarGz } from "./tarball.mjs";

/**
 * Two commits of the fixture repository that hold the Python fixture snapshot (pyFixture.mjs PY_FILES) and have NO stored snapshot. They
 * are not PY_IDENTITY's commits: the Python phase (pyPhase.mjs) runs earlier in the same profile and publishes snapshots for those.
 */
export const PY_JOURNEY_SHAS = Object.freeze(["8".repeat(40), "9".repeat(40)]);
export const PY_START_FILE = "app.py";
/** The gesture token: `y = helper()` (app.py line 7). Its definition is `def helper()` in another file (pkg/core.py line 9). */
export const PY_CLICK = Object.freeze({ file: "app.py", line: 7, token: "helper" });

/** py1: Dismiss by button on the idle and on the finished view; py2: Escape on both. */
export const PY_FLOWS = Object.freeze([
  Object.freeze({ key: "py1", sha: PY_JOURNEY_SHAS[0], idle: "button", finished: "button" }),
  Object.freeze({ key: "py2", sha: PY_JOURNEY_SHAS[1], idle: "escape", finished: "escape" }),
]);

const PY_SOURCES = Object.keys(PY_FILES).filter((p) => /\.py$/.test(p));

/**
 * The pages and tarballs the harness serves for the Python journey: a blob page for every Python file at every journey commit (so the
 * definition navigation lands on a real fixture document), and one codeload tarball per commit holding PY_FILES (notes.txt included).
 */
export function pyJourneyFixture(identity = IDENTITY) {
  const pages = new Map();
  const startUrls = {};
  const tarballs = new Map();
  for (const sha of PY_JOURNEY_SHAS) {
    for (const path of PY_SOURCES) {
      const p = buildBlobPage({ owner: identity.owner, repo: identity.repo, sha, path, source: PY_FILES[path] });
      pages.set(p.url, p);
      if (path === PY_START_FILE) startUrls[sha] = p.url;
    }
    tarballs.set(
      `https://codeload.github.com/${identity.owner}/${identity.repo}/tar.gz/${sha}`,
      tarGz(`${identity.repo}-${sha}`, PY_FILES),
    );
  }
  return { pages, startUrls, tarballs, shas: [...PY_JOURNEY_SHAS] };
}

/** One tarball hold per journey commit (indexProgress.mjs): the response waits until a running job card was recorded. */
export function pyTarballHolds(tarballs, now) {
  return new Map([...tarballs.keys()].map((url) => [url, createTarballHold({ now })]));
}

const ENTRY_BUTTONS = /^(Index this version|Start indexing)$/;

/**
 * A terminal job card, judged by its buttons only (no product text is assumed): a card that is neither the offer nor the idle view and
 * shows no Cancel. A running or starting job shows Cancel; a finished, failed or cancelled job does not.
 */
export const isTerminalJobCard = (c) =>
  !c.buttons.some((b) => ENTRY_BUTTONS.test(b.label)) &&
  !c.buttons.some((b) => b.label === "Cancel" && b.visible) &&
  c.buttons.some((b) => b.visible);

const shown = (c) => c.buttons.filter((b) => b.visible).map((b) => b.label);
const view = (cards) => cards.map((c) => ({ text: c.text, shown: shown(c) }));

/**
 * One Python index flow. `h` holds the github phase's own helpers (the same ones its TypeScript index flows use). Returns the trace; never
 * throws (an exception is recorded as `error`).
 */
export async function runPyJourneyFlow(h, flow) {
  const { cdp, pageSession, evalPage, waitFor, sleep, now, mouse, press, header, defMod, cardsNow } = h;
  const rec = {
    key: flow.key,
    sha: flow.sha,
    startUrl: h.startUrls[flow.sha],
    click: { ...PY_CLICK },
    idleDismissedWith: flow.idle,
    finishedDismissedWith: flow.finished,
    steps: [],
  };
  const step = async (name) => {
    const cards = await cardsNow();
    rec.steps.push({ step: name, t: now(), cards: view(cards) });
    return cards;
  };
  const waitButton = (label, ms = 20_000) =>
    waitFor(
      `the "${label}" button`,
      async () => (await cardsNow()).some((c) => c.buttons.some((b) => b.label === label && b.visible)),
      ms,
    ).catch(() => false);
  try {
    // The worker's call budget is spent by the steps before: wait the window out (as ghPhase indexFlow does).
    await sleep(h.budgetWindowMs);
    await cdp.send("Page.navigate", { url: rec.startUrl }, pageSession);
    const ready = await waitFor(
      `the Python journey document ${flow.key}`,
      async () => {
        try {
          return (
            (await evalPage(
              `location.href === ${JSON.stringify(rec.startUrl)} && document.readyState === "complete"`,
            )) === true
          );
        } catch {
          return false;
        }
      },
      30_000,
    ).catch(() => false);
    if (!ready) {
      rec.error = "the start page did not load";
      return rec;
    }
    const col = locate(PY_CLICK.file, PY_CLICK.line, PY_CLICK.token);
    await mouse("mouseMoved", header.x, header.y, 1);
    await sleep(300);
    const rect = await evalPage(
      `(() => { const r = document.querySelector('.react-code-lines #LC${PY_CLICK.line}')?.getBoundingClientRect(); return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null; })()`,
    ).catch(() => null);
    if (rect === null) {
      rec.error = "the code line is missing";
      return rec;
    }
    const centre = centreOf(rect);
    await mouse("mouseMoved", centre.x, centre.y, 1);
    await sleep(3000); // the chunk loads and asks for the shard of THIS commit
    await evalPage(`window.__cibPyFlowMarker = ${JSON.stringify(flow.key)}`);
    const gesture = async () => {
      const pt = await evalPage(tokenPointExpression(PY_CLICK.line, col, PY_CLICK.token.length)).catch(() => null);
      if (pt !== null) await press(pt, defMod);
      return pt !== null;
    };
    const golden = flow.key === "py1";
    // 1. unindexed: the offer, then the idle indexing view, then Dismiss or Escape on it.
    rec.firstGesture = await gesture();
    await waitButton("Index this version");
    await step("after-first-gesture");
    if (golden) await h.goldenShot("py-unindexed-offer");
    rec.offerPressed = await h.pressCardButton("Index this version");
    await waitButton("Start indexing", 5_000);
    await step("idle-view");
    if (flow.idle === "button") rec.idleDismissPressed = await h.pressCardButton("Dismiss");
    else await h.pressEscape();
    await sleep(600);
    await step("after-idle-dismiss");
    // 2. offer again, start the real job, sample its card until it ends.
    await gesture();
    await waitButton("Index this version");
    rec.offerPressedAgain = await h.pressCardButton("Index this version");
    await waitButton("Start indexing", 5_000);
    const hold = h.holds.get(`https://codeload.github.com/${h.identity.owner}/${h.identity.repo}/tar.gz/${flow.sha}`);
    const sampler = createProgressSampler({
      readCards: cardsNow,
      sleep,
      onRunningCard: () => hold?.markRunningCard(),
    });
    rec.startPressed = await h.pressCardButton("Start indexing");
    const ended = rec.startPressed
      ? await waitFor(
          `the Python index job ${flow.key} to end`,
          async () => ((await cardsNow()).some(isTerminalJobCard) ? true : null),
          90_000,
        ).catch(() => null)
      : null;
    const sampled = await sampler.stop();
    rec.progress = { texts: sampled.texts, cancelSeen: sampled.cancelSeen, endedWithinBudget: ended === true };
    rec.tarballHold = hold === undefined ? null : { ...hold.evidence };
    await step("job-ended");
    if (golden) await h.goldenShot("py-index-finished");
    if (flow.finished === "button") rec.finishedDismissPressed = await h.pressCardButton("Dismiss");
    else await h.pressEscape();
    await sleep(600);
    await step("after-finished-dismiss");
    // 3. the very next gesture on the same document. A cross-file target of a complete index navigates (ADR-0004), so every card seen
    // between the gesture and the navigation is recorded, and so is every Document request.
    rec.markerBeforeGesture = await evalPage("window.__cibPyFlowMarker").catch(() => null);
    rec.hrefBeforeGesture = await evalPage("location.href").catch(() => null);
    const handledBefore = h.handled.length;
    const gestureAt = now();
    rec.secondGesture = await gesture();
    const seen = [];
    await waitFor(
      "a navigation or a card after the next gesture",
      async () => {
        const cards = await cardsNow();
        for (const c of view(cards))
          if (!seen.some((s) => s.text === c.text && JSON.stringify(s.shown) === JSON.stringify(c.shown))) seen.push(c);
        return h.handled.slice(handledBefore).some((x) => x.resourceType === "Document") || cards.length > 0
          ? true
          : null;
      },
      15_000,
    ).catch(() => null);
    // a card may be followed by a navigation (or the reverse): keep observing for a bounded window
    await waitFor(
      "the definition document",
      async () => {
        try {
          return (await evalPage(
            `location.href !== ${JSON.stringify(rec.startUrl)} && document.readyState === "complete"`,
          )) === true
            ? true
            : null;
        } catch {
          return null;
        }
      },
      8_000,
    ).catch(() => null);
    rec.cardsAfterGesture = seen;
    rec.documentRequestsAfterGesture = h.handled
      .slice(handledBefore)
      .filter((x) => x.resourceType === "Document")
      .map((x) => ({ url: x.url, kind: x.kind, afterGestureMs: x.t - gestureAt }));
    rec.tabUrl = await cdp
      .send("Page.getNavigationHistory", {}, pageSession, 20_000)
      .then((x) => x.entries[x.currentIndex]?.url ?? null)
      .catch(() => null);
    if (golden) await h.goldenShot("py-definition-destination");
    rec.pipeline = {
      tarballRequests: h.apiLog.filter(
        (l) => l.tarball === true && l.answered === true && String(l.url).endsWith(`/tar.gz/${flow.sha}`),
      ).length,
      source: "the worker downloaded this commit's Python fixture tarball (harness API log)",
    };
  } catch (e) {
    rec.error = String(e?.message ?? e).slice(0, 300);
  }
  return rec;
}
