// Pure judges of the golden journey (CIB-102). Input is a normalized FLOW observed in a real browser (g1.mjs, g2.mjs) and the literal
// expectation from scenarios.mjs; output is { ok, reasons, observed }. No browser, no extension code: unit-tested in judge.test.mjs,
// including with deliberately broken observations (negative controls).
//
// A card is { text, shown } where `text` is the card's text (button labels excluded) and `shown` the labels of its VISIBLE buttons.
// A flow is { offer, idle, afterIdleDismiss, jobEnded, afterFinishedDismiss, next, progress, marker, markerExpected, documentRequests,
// openUrl, pipelineEvidence } with every field null when it was not observed (a null mandatory field is a FAIL: a step that never
// happened cannot pass).

import { judgePyCompletion, judgePyIndexing, judgePyNext, judgePyProgress, judgePyResult } from "./pyJourney.mjs";
import { judgePyLive } from "./pyLive.mjs";
import { CANCELLED_SENTENCE, OFFER_SENTENCE, PARTIAL_SENTENCE } from "./scenarios.mjs";

const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const textOf = (cards) => (cards ?? []).map((c) => c.text).join(" | ");
const summarize = (cards) => (cards ?? []).map((c) => ({ text: c.text, shown: c.shown }));
const verdict = (reasons, observed) => ({ ok: reasons.length === 0, reasons, observed });

export function judgeOffer(flow) {
  const reasons = [];
  if (flow.offer === null) reasons.push("the first lookup was never observed");
  else {
    const card = flow.offer.find((c) => c.text.includes(OFFER_SENTENCE));
    if (card === undefined) reasons.push(`no card says "${OFFER_SENTENCE}"`);
    else if (!sameSet(card.shown, ["Index this version", "Dismiss"]))
      reasons.push(`visible buttons are ${JSON.stringify(card.shown)}, expected exactly [Dismiss, Index this version]`);
  }
  return verdict(reasons, summarize(flow.offer));
}

export function judgeIndexing(flow) {
  const reasons = [];
  if (flow.idle === null) reasons.push("the idle indexing view was never observed");
  else {
    const view = flow.idle.find((c) => c.shown.includes("Start indexing"));
    if (view === undefined) reasons.push("no view offers Start indexing");
    else {
      if (!view.shown.includes("Dismiss")) reasons.push("Dismiss is not offered on the idle view");
      if (view.shown.includes("Cancel")) reasons.push("Cancel is offered with no job");
    }
  }
  if (flow.jobEnded === null) reasons.push("the job never ended (no finished card)");
  else if (!/Partial index:|Indexing complete/.test(textOf(flow.jobEnded)))
    reasons.push(`the job did not end in a finished card: ${JSON.stringify(textOf(flow.jobEnded))}`);
  if (flow.pipelineEvidence === null || flow.pipelineEvidence.jobRequests < 1)
    reasons.push(
      "no evidence that the index job ran through the worker pipeline (a pre-populated index does not count)",
    );
  return verdict(reasons, {
    idle: summarize(flow.idle),
    jobEnded: summarize(flow.jobEnded),
    pipeline: flow.pipelineEvidence,
  });
}

const RUNNING = /Indexing|Downloading|Extracting|Preparing/;
const FINISHED = /Partial index:|Indexing complete/;

/**
 * Progress: the distinct states the card showed while the job ran (texts in order of first sight). INDEX-003 proves that a RUNNING job card
 * and then a state of the job's end were observed, and that every "Indexing N of M files" text is sane (N <= M, never going backwards). It
 * does not prove a smooth progression: the product may show only start, running and finished states.
 */
export function judgeProgress(flow, expected = {}) {
  const reasons = [];
  const texts = (flow.progress ?? []).filter((t) => typeof t === "string");
  const isFinished = (t) => FINISHED.test(t);
  const isRunning = (t) => RUNNING.test(t) && !isFinished(t);
  const counts = [];
  for (const t of texts) {
    const m = /Indexing (\d+) of (\d+) files/.exec(t);
    if (m !== null) counts.push([Number(m[1]), Number(m[2])]);
  }
  for (let i = 0; i < counts.length; i++) {
    if (counts[i][0] > counts[i][1]) reasons.push(`progress ${counts[i][0]} of ${counts[i][1]} exceeds its total`);
    if (i > 0 && counts[i][0] < counts[i - 1][0])
      reasons.push(`progress went backwards: ${counts[i - 1][0]} then ${counts[i][0]}`);
  }
  const states = [...new Set(texts.filter((t) => isRunning(t) || isFinished(t)))];
  const firstRunning = texts.findIndex(isRunning);
  const lastFinished = texts.findLastIndex(isFinished);
  const min = expected.minProgressStates ?? 1;
  if (expected.requireCounts === true && counts.length === 0)
    reasons.push('no "Indexing N of M files" text was observed');
  if (expected.requireCancelOnRunning === true && flow.runningCardHasCancel !== true)
    reasons.push("no running job card with a visible Cancel button was recorded");
  if (flow.tarballHold?.releasedBy === "failsafe-30s")
    reasons.push("the held tarball was released by the 30 s failsafe, not by a recorded running card");
  if (!texts.some(isRunning)) reasons.push("no running-job state (Indexing, Downloading, Extracting) was observed");
  if (states.length < min) reasons.push(`${states.length} distinct state(s) observed, expected at least ${min}`);
  if (min > 1 && !(firstRunning >= 0 && lastFinished > firstRunning))
    reasons.push("a running state followed by a finished state was not observed in that order");
  return verdict(reasons, {
    samples: texts.length,
    distinct: states.length,
    first: states[0] ?? null,
    last: states.at(-1) ?? null,
  });
}

export function judgeCompletion(flow) {
  const reasons = [];
  const cards = flow.jobEnded;
  if (cards === null) reasons.push("the finished view was never observed");
  else {
    if (cards.length !== 1) reasons.push(`${cards.length} message cards, expected exactly 1`);
    const card = cards.find((c) => c.text.includes("Partial index:"));
    if (card === undefined) reasons.push("no card carries the Partial index text");
    else {
      if (!card.text.includes(PARTIAL_SENTENCE))
        reasons.push(`the text is not "${PARTIAL_SENTENCE}": ${JSON.stringify(card.text)}`);
      if (/skipped/i.test(card.text)) reasons.push("the text claims skipped files");
      if (!sameSet(card.shown, ["Dismiss"]))
        reasons.push(`visible buttons are ${JSON.stringify(card.shown)}, expected exactly [Dismiss]`);
    }
  }
  return verdict(reasons, summarize(cards));
}

export function judgeIdleDismissed(flow) {
  const reasons = [];
  if (flow.afterIdleDismiss === null) reasons.push("the state after dismissing the idle view was never observed");
  else if (flow.afterIdleDismiss.length !== 0) reasons.push(`${flow.afterIdleDismiss.length} card(s) still shown`);
  return verdict(reasons, summarize(flow.afterIdleDismiss));
}

/** CIB-144 cancel: Cancel on the running job leaves the plain cancelled text with Try again and no Cancel. */
export function judgeCancel(flow) {
  const reasons = [];
  if (flow.cancelPressed !== true) reasons.push("Cancel was not visible on the running job, so it was never pressed");
  else if (flow.afterCancel === null) reasons.push("the state after Cancel was never observed");
  else {
    const card = flow.afterCancel.find((c) => c.text.includes(CANCELLED_SENTENCE));
    if (card === undefined)
      reasons.push(`no card says "${CANCELLED_SENTENCE}": ${JSON.stringify(textOf(flow.afterCancel))}`);
    else {
      if (!card.shown.includes("Try again"))
        reasons.push(`visible buttons are ${JSON.stringify(card.shown)}, expected Try again`);
      if (card.shown.includes("Cancel")) reasons.push("Cancel is still offered after the job was cancelled");
    }
  }
  return verdict(reasons, summarize(flow.afterCancel));
}

/** CIB-144 retry: Try again after Cancel starts a second job (Cancel visible again) that ends in the plain Partial card with Dismiss only. */
export function judgeRetry(flow) {
  const reasons = [];
  if (flow.retryPressed !== true) reasons.push("Try again was not pressed (no cancelled card offered it)");
  else {
    if (flow.retryRunning === null) reasons.push("no second running job (Cancel visible) was observed after Try again");
    if (flow.retryEnded === null) reasons.push("the second job's end was never observed");
    else {
      const done = flow.retryEnded.filter((c) => c.text.includes(PARTIAL_SENTENCE));
      if (done.length !== 1) reasons.push(`${done.length} card(s) say "${PARTIAL_SENTENCE}", expected exactly 1`);
      else if (!sameSet(done[0].shown, ["Dismiss"]))
        reasons.push(`visible buttons are ${JSON.stringify(done[0].shown)}, expected exactly [Dismiss]`);
    }
  }
  return verdict(reasons, { running: summarize(flow.retryRunning), ended: summarize(flow.retryEnded) });
}

/** The very next lookup on the same document. `variant` is direct, dismiss or escape. */
export function judgeNext(flow, variant) {
  const reasons = [];
  if (variant !== "direct") {
    if (flow.afterFinishedDismiss === null)
      reasons.push(`the state after ${variant} on the finished view was never observed`);
    else if (flow.afterFinishedDismiss.length !== 0)
      reasons.push(`${flow.afterFinishedDismiss.length} card(s) still shown after ${variant} on the finished view`);
  }
  if (flow.next === null) reasons.push("the next lookup was never observed");
  else {
    const all = textOf(flow.next);
    if (flow.next.length !== 1) reasons.push(`${flow.next.length} message cards, expected exactly 1`);
    if (all.includes("definitions are shown only where verified"))
      reasons.push("the finished index view is still shown");
    if (/not indexed|Index this version/i.test(all))
      reasons.push('"not indexed" is shown: the held answer was not replaced');
  }
  if (flow.marker !== flow.markerExpected)
    reasons.push(
      `the document marker is ${JSON.stringify(flow.marker)}, expected ${JSON.stringify(flow.markerExpected)}: the page was reloaded`,
    );
  if (flow.documentRequests !== 0)
    reasons.push(`${flow.documentRequests} Document request(s) after the lookup, expected 0 (no reload)`);
  return verdict(reasons, {
    afterFinishedDismiss: summarize(flow.afterFinishedDismiss),
    next: summarize(flow.next),
    marker: flow.marker,
    documentRequests: flow.documentRequests,
  });
}

export function judgeResult(flow, expected) {
  const reasons = [];
  if (flow.next === null) reasons.push("the next lookup was never observed");
  else {
    const card = flow.next.find((c) => c.text.includes(expected.label));
    if (card === undefined)
      reasons.push(`no card says exactly "${expected.label}": ${JSON.stringify(textOf(flow.next))}`);
    else {
      if (!sameSet(card.shown, ["Open", "Dismiss"]))
        reasons.push(`visible buttons are ${JSON.stringify(card.shown)}, expected exactly [Dismiss, Open]`);
      if (/No definition found|Go to definition is unavailable/.test(card.text))
        reasons.push("a miss or unavailable message is mixed into the label");
    }
  }
  return verdict(reasons, summarize(flow.next));
}

export function judgeOpen(flow, expected) {
  const reasons = [];
  if (expected.openUrl === null) reasons.push("no Open URL is defined for this layer");
  else if (flow.openUrl === null) reasons.push("Open was never pressed or the tab URL was not read");
  else if (flow.openUrl !== expected.openUrl)
    reasons.push(`the tab URL is ${flow.openUrl}, expected exactly ${expected.openUrl}`);
  return verdict(reasons, { url: flow.openUrl });
}

/** Stale: a page whose embedded commit disagrees with the URL gets the stale chip, sends nothing and navigates nowhere. */
export function judgeStale(flow) {
  const reasons = [];
  if (flow.neverNavigates !== "PASS")
    reasons.push(`the wrong-commit hint navigated or was not observed: ${flow.neverNavigates}`);
  if (flow.staleChip !== "PASS") reasons.push(`the stale chip was not shown: ${flow.staleChip}`);
  if (flow.workerRequests !== 0)
    reasons.push(`worker API requests after the wrong-commit hint: ${flow.workerRequests}, expected 0`);
  return verdict(reasons, flow);
}

/** Partial: on a stored partial index a member access says the partial-index text, the worker reply is partial and nothing navigates. */
export function judgePartial(flow) {
  const reasons = [];
  for (const [k, what] of [
    ["memberText", "a member access did not say the partial-index text"],
    ["workerReply", "the worker reply was not a partial answer without external data"],
    ["click", "the partial click did not show the label or navigated"],
  ])
    if (flow[k] !== "PASS") reasons.push(`${what}: ${flow[k]}`);
  return verdict(reasons, flow);
}

const collapse = (t) => (typeof t === "string" ? t.replace(/\s+/g, " ").trim() : t);

/**
 * Hover (GJ-TS-HOVER-001, HOVER-SEMANTICS.md H2/H4): flow = { observations: [{ file, line, token, text }] } with `text` the hover string shown
 * for that token, or null when none was shown. Every expected case needs an observation for exactly its (file, line, token) whose collapsed
 * text equals the collapsed literal; no observation, a null text or a different token is a FAIL.
 */
export function judgeHover(flow, expected) {
  const reasons = [];
  const obs = flow.observations ?? null;
  if (!Array.isArray(obs)) reasons.push("no hover observations were recorded");
  else
    for (const c of expected.hover.cases) {
      const o = obs.find((x) => x.file === c.file && x.line === c.line && x.token === c.token);
      if (o === undefined) reasons.push(`${c.id}: no hover was observed for ${c.token} at ${c.file}:${c.line}`);
      else if (o.text === null || o.text === undefined)
        reasons.push(`${c.id}: no hover text was shown (expected "${c.expected}")`);
      else if (collapse(o.text) !== collapse(c.expected))
        reasons.push(`${c.id}: hover text is "${o.text}", expected exactly "${c.expected}"`);
    }
  return verdict(reasons, obs);
}

/** scenario id -> (flow, expectedForLayer, flowKey) -> verdict */
export const JUDGES = Object.freeze({
  "GJ-TS-INDEX-001": (f) => judgeOffer(f),
  "GJ-TS-INDEX-002": (f) => judgeIndexing(f),
  "GJ-TS-INDEX-003": (f, e) => judgeProgress(f, e),
  "GJ-TS-INDEX-004": (f) => judgeCompletion(f),
  "GJ-TS-IDLE-001": (f) => judgeIdleDismissed(f),
  "GJ-TS-IDLE-002": (f) => judgeIdleDismissed(f),
  "GJ-TS-CANCEL-001": (f) => judgeCancel(f),
  "GJ-TS-RETRY-001": (f) => judgeRetry(f),
  "GJ-TS-NEXT-001": (f) => judgeNext(f, "direct"),
  "GJ-TS-NEXT-002": (f) => judgeNext(f, "dismiss"),
  "GJ-TS-NEXT-003": (f) => judgeNext(f, "escape"),
  "GJ-TS-RESULT-001": (f, e) => judgeResult(f, e),
  "GJ-TS-OPEN-001": (f, e) => judgeOpen(f, e),
  "GJ-TS-STALE-001": (f) => judgeStale(f),
  "GJ-TS-PARTIAL-001": (f) => judgePartial(f),
  "GJ-TS-HOVER-001": (f, e) => judgeHover(f, e),
  // Python (CIB-103; pyJourney.mjs). `e` is PY_EXPECT[layer]; the offer, the idle dismissal and the Open URL reuse the judges above.
  "GJ-PY-INDEX-001": (f) => judgeOffer(f),
  "GJ-PY-INDEX-002": (f) => judgePyIndexing(f),
  "GJ-PY-INDEX-003": (f, e) => judgePyProgress(f, e),
  "GJ-PY-INDEX-004": (f) => judgePyCompletion(f),
  "GJ-PY-IDLE-001": (f) => judgeIdleDismissed(f),
  "GJ-PY-IDLE-002": (f) => judgeIdleDismissed(f),
  "GJ-PY-NEXT-001": (f) => judgePyNext(f),
  "GJ-PY-RESULT-001": (f) => judgePyResult(f),
  "GJ-PY-OPEN-001": (f, e, k) => judgeOpen(f, { openUrl: e.openUrl?.[k] ?? null }),
  "GJ-PY-JOURNEY-001": (f, e) => judgePyLive(f, e),
});
