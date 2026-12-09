// Pure judges of the Python user journey on G1 (CIB-103). EXPERIMENTAL Python: nothing here is an accuracy or support claim.
// Input is the Python flow the harness recorded (ghPhase + tools/chrome-e2e/pyJourney.mjs, PY_VERIFY run, report.github.informational
// .pyJourney), normalized by `pyFlowsFromReport`; output is { ok, reasons, observed } like judge.mjs. The expectations are the literals of
// scenarios.mjs (PY_EXPECT) and the contract rules cited there. No product text is assumed for a Python job card: a running card is one
// with a visible Cancel, a finished card one whose visible buttons are exactly [Dismiss]. The texts are recorded, never judged
// (GJ-PY-TEXT-001 is NOT_VERIFIED).
//
// A flow is { offer, idle, afterIdleDismiss, jobEnded, afterFinishedDismiss, progress, runningCardHasCancel, tarballHold, marker,
// markerExpected, gestured, startUrl, cardsAfterGesture, documentRequests, openUrl, pipelineEvidence, error }; a null field was not
// observed, and a null mandatory field is a FAIL (a step that never happened cannot pass).

export const PY_FLOW_KEYS = Object.freeze(["py1", "py2"]);

const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const summarize = (cards) => (cards ?? []).map((c) => ({ text: c.text, shown: c.shown }));
const verdict = (reasons, observed) => ({ ok: reasons.length === 0, reasons, observed });
const dismissOnly = (c) => sameSet(c.shown, ["Dismiss"]);
const noFragment = (url) => String(url).split("#")[0];

/** The Python flows of a harness report (the PY_VERIFY run's own report.json: that run has no Tier A child). */
export function pyFlowsFromReport(report) {
  const journey = report?.github?.informational?.pyJourney;
  const flows = {};
  for (const key of PY_FLOW_KEYS) {
    const r = journey?.[key];
    if (r === undefined || r === null) continue;
    const at = (step) => r.steps?.find((s) => s.step === step)?.cards ?? null;
    flows[key] = {
      error: r.error ?? null,
      offer: at("after-first-gesture"),
      idle: at("idle-view"),
      afterIdleDismiss: at("after-idle-dismiss"),
      jobEnded: at("job-ended"),
      afterFinishedDismiss: at("after-finished-dismiss"),
      finishedDismissedWith: r.finishedDismissedWith ?? null,
      progress: r.progress?.texts ?? null,
      runningCardHasCancel: r.progress?.cancelSeen ?? null,
      tarballHold: r.tarballHold ?? null,
      marker: r.markerBeforeGesture ?? null,
      markerExpected: key,
      gestured: r.secondGesture ?? null,
      startUrl: r.startUrl ?? null,
      cardsAfterGesture: r.cardsAfterGesture ?? null,
      documentRequests: r.documentRequestsAfterGesture ?? null,
      openUrl: r.tabUrl ?? null,
      pipelineEvidence:
        r.pipeline === undefined || r.pipeline === null
          ? null
          : { jobRequests: r.pipeline.tarballRequests, source: r.pipeline.source },
    };
  }
  return flows;
}

/** GJ-PY-INDEX-002: the idle view, a job through the worker pipeline, a finished card (Dismiss only). */
export function judgePyIndexing(flow) {
  const reasons = [];
  if (flow.error !== null && flow.error !== undefined) reasons.push(`the flow stopped: ${flow.error}`);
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
  else if (!flow.jobEnded.some(dismissOnly))
    reasons.push(
      `the job did not end in a finished card (visible buttons exactly [Dismiss]): ${JSON.stringify(summarize(flow.jobEnded))}`,
    );
  if (flow.pipelineEvidence === null || !(flow.pipelineEvidence.jobRequests >= 1))
    reasons.push(
      "no evidence that the index job ran through the worker pipeline (a pre-populated index does not count)",
    );
  return verdict(reasons, {
    idle: summarize(flow.idle),
    jobEnded: summarize(flow.jobEnded),
    pipeline: flow.pipelineEvidence,
  });
}

/** GJ-PY-INDEX-003: a recorded running card (visible Cancel) that released the held tarball, then the finished card. */
export function judgePyProgress(flow, expected = {}) {
  const reasons = [];
  const texts = (flow.progress ?? []).filter((t) => typeof t === "string");
  const finished = flow.jobEnded?.length === 1 && dismissOnly(flow.jobEnded[0]) ? flow.jobEnded[0].text : null;
  if (flow.runningCardHasCancel !== true) reasons.push("no running job card with a visible Cancel button was recorded");
  if (flow.tarballHold === null || flow.tarballHold === undefined) reasons.push("no tarball hold was recorded");
  else if (flow.tarballHold.releasedBy === "failsafe-30s")
    reasons.push("the held tarball was released by the 30 s failsafe, not by a recorded running card");
  const distinct = [...new Set(texts)];
  const min = expected.minProgressStates ?? 2;
  if (distinct.length < min) reasons.push(`${distinct.length} distinct state(s) observed, expected at least ${min}`);
  if (finished === null) reasons.push("no single finished card to compare the last state with");
  else {
    if (texts.at(-1) !== finished) reasons.push("the last sampled state is not the finished card");
    if (texts[0] === finished)
      reasons.push("the first sampled state is already the finished card (no running state first)");
  }
  const counts = [];
  for (const t of texts) {
    const m = /(\d+) of (\d+) files/.exec(t);
    if (m !== null) counts.push([Number(m[1]), Number(m[2])]);
  }
  for (let i = 0; i < counts.length; i++) {
    if (counts[i][0] > counts[i][1]) reasons.push(`progress ${counts[i][0]} of ${counts[i][1]} exceeds its total`);
    if (i > 0 && counts[i][0] < counts[i - 1][0])
      reasons.push(`progress went backwards: ${counts[i - 1][0]} then ${counts[i][0]}`);
  }
  return verdict(reasons, {
    samples: texts.length,
    distinct: distinct.length,
    texts: distinct,
    hold: flow.tarballHold ?? null,
  });
}

/** GJ-PY-INDEX-004: exactly one finished card, Dismiss only, no skipped-files claim. Its text is recorded, not judged. */
export function judgePyCompletion(flow) {
  const reasons = [];
  const cards = flow.jobEnded;
  if (cards === null) reasons.push("the finished view was never observed");
  else {
    if (cards.length !== 1) reasons.push(`${cards.length} message cards, expected exactly 1`);
    const card = cards[0];
    if (card !== undefined) {
      if (!dismissOnly(card))
        reasons.push(`visible buttons are ${JSON.stringify(card.shown)}, expected exactly [Dismiss]`);
      if (/skipped/i.test(card.text)) reasons.push("the text claims skipped files");
    }
  }
  return verdict(reasons, summarize(cards));
}

/** GJ-PY-NEXT-001: the finished view is gone, then the next gesture on the same document is answered without a reload. */
export function judgePyNext(flow) {
  const reasons = [];
  const how = flow.finishedDismissedWith ?? "dismiss";
  if (flow.afterFinishedDismiss === null)
    reasons.push(`the state after ${how} on the finished view was never observed`);
  else if (flow.afterFinishedDismiss.length !== 0)
    reasons.push(`${flow.afterFinishedDismiss.length} card(s) still shown after ${how} on the finished view`);
  if (flow.marker !== flow.markerExpected)
    reasons.push(
      `the document marker is ${JSON.stringify(flow.marker)}, expected ${JSON.stringify(flow.markerExpected)}: the page was reloaded before the gesture`,
    );
  if (flow.gestured !== true) reasons.push("the next gesture was never made");
  if (flow.documentRequests === null) reasons.push("the Document requests after the gesture were never recorded");
  else if (flow.startUrl !== null && flow.documentRequests.some((d) => noFragment(d.url) === flow.startUrl))
    reasons.push("the start page was requested again after the gesture (a reload)");
  const after = flow.cardsAfterGesture ?? [];
  if (flow.cardsAfterGesture === null) reasons.push("the cards after the gesture were never recorded");
  if (after.some((c) => /not indexed|Index this version/i.test(`${c.text} ${c.shown.join(" ")}`)))
    reasons.push('"not indexed" is shown after the gesture: the held answer was not replaced');
  const finishedText = flow.jobEnded?.[0]?.text;
  if (finishedText !== undefined && after.some((c) => c.text === finishedText))
    reasons.push("the finished index view is shown again after the gesture");
  return verdict(reasons, {
    afterFinishedDismiss: summarize(flow.afterFinishedDismiss),
    marker: flow.marker,
    cardsAfterGesture: summarize(flow.cardsAfterGesture),
    documentRequests: flow.documentRequests,
  });
}

/** GJ-PY-RESULT-001: no message card; exactly one Document request, a blob URL at the start page's commit (ADR-0004 navigation). */
export function judgePyResult(flow) {
  const reasons = [];
  if (flow.cardsAfterGesture === null) reasons.push("the cards after the gesture were never recorded");
  else if (flow.cardsAfterGesture.length !== 0)
    reasons.push(
      `a message card was shown instead of a navigation: ${JSON.stringify(summarize(flow.cardsAfterGesture))}`,
    );
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([0-9a-f]{40})\//.exec(flow.startUrl ?? "");
  if (flow.documentRequests === null) reasons.push("the Document requests after the gesture were never recorded");
  else if (flow.documentRequests.length !== 1)
    reasons.push(`${flow.documentRequests.length} Document request(s) after the gesture, expected exactly 1`);
  else if (m === null) reasons.push("the start page URL is not a blob URL");
  else if (!flow.documentRequests[0].url.startsWith(`https://github.com/${m[1]}/${m[2]}/blob/${m[3]}/`))
    reasons.push(`the navigation ${flow.documentRequests[0].url} is not at the start page's commit ${m[3]}`);
  return verdict(reasons, {
    cardsAfterGesture: summarize(flow.cardsAfterGesture),
    documentRequests: flow.documentRequests,
  });
}

/** Expectations for a control that mutates the Python EXPECTATION (cli.mjs): a URL at another commit, or a line off by one. */
export function tamperedPyExpect(name, e) {
  const each = (fn) => ({ ...e, openUrl: Object.fromEntries(Object.entries(e.openUrl).map(([k, u]) => [k, fn(u)])) });
  if (name === "py-wrong-commit")
    return each((u) => u.replace(/[0-9a-f]{40}/, (sha) => sha.slice(0, 39) + (sha[39] === "e" ? "f" : "e")));
  if (name === "py-tamper-line") return each((u) => u.replace(/#L(\d+)$/, (_, n) => `#L${Number(n) + 1}`));
  return e;
}
