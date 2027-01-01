// Pure judge of the live Python journey (GJ-PY-JOURNEY-001, CIB-45) on a real public repository at a pinned commit. EXPERIMENTAL Python:
// a PASS here is one observed journey on one repository, never an accuracy or support claim. Input is the flow g2.mjs recorded in a real
// Chrome for Testing; `e` is PY_EXPECT.g2 (literals written from the repository text at the pinned commit). Like judge.mjs: { ok, reasons,
// observed }; a null field was not observed and a mandatory null is a FAIL.

const sameCard = (c) => ({ text: c.text, shown: c.shown });

export function judgePyLive(flow, e) {
  const reasons = [];
  if (flow.error !== null && flow.error !== undefined) reasons.push(`the flow stopped: ${flow.error}`);

  // offer and a finished index job
  if (flow.offer === null || flow.offer === undefined) reasons.push("the unindexed offer was never observed");
  else if (!flow.offer.some((c) => c.shown.includes("Index this version")))
    reasons.push("the first lookup did not offer Index this version");
  const ended = flow.jobEnded?.map((c) => c.text).join(" | ") ?? null;
  if (ended === null) reasons.push("the index job never finished (no finished view observed)");
  else if (!/Indexing complete|Partial index:/.test(ended)) reasons.push(`the index job did not finish: ${ended}`);

  // definition on the same pinned commit, then back
  if (flow.openUrl !== e.openUrl)
    reasons.push(`definition: Open landed on ${flow.openUrl ?? "nothing"}, expected exactly ${e.openUrl}`);
  if (flow.backUrl !== e.startUrl)
    reasons.push(`back: the page after history back was ${flow.backUrl ?? "not observed"}, expected ${e.startUrl}`);

  // usages
  const u = flow.usages;
  if (u === null || u === undefined) reasons.push("usages: the panel was never observed");
  else if (u.state !== "usages" && u.state !== "partial") reasons.push(`usages: panel state ${u.state}`);
  else if (u.rows.length === 0) reasons.push("usages: the panel has no rows");
  else {
    const missing = e.usageRows.filter((want) => !u.rows.includes(want));
    if (missing.length > 0)
      reasons.push(`usages: missing row(s) ${JSON.stringify(missing)}; got ${JSON.stringify(u.rows)}`);
  }

  // dashboard (options page) and revision
  const sec = flow.dashboard?.sections?.find((s) => s.heading === `Repository ${e.repoId}`);
  if (flow.dashboard === null || flow.dashboard === undefined)
    reasons.push("dashboard: the options page was never observed");
  else if (flow.dashboard.h1 !== "RefWing index storage") reasons.push(`dashboard: title ${flow.dashboard.h1}`);
  else if (sec === undefined) reasons.push(`dashboard: no section for Repository ${e.repoId}`);
  else {
    if (!(sec.latest ?? "").startsWith(`Latest indexed: ${e.shaShort}`))
      reasons.push(`revision: the dashboard says "${sec.latest}", expected Latest indexed: ${e.shaShort}`);
    if (!/\bpython\b/i.test(sec.latest ?? ""))
      reasons.push(`dashboard: the latest line does not name python: "${sec.latest}"`);
    if (sec.clearLabel !== `Clear Repository ${e.repoId}`)
      reasons.push(`dashboard: clear button label ${sec.clearLabel}`);
  }

  // clear
  const after = flow.afterClear;
  if (after === null || after === undefined) reasons.push("clear: the page after Clear was never observed");
  else {
    if (after.sections.some((s) => s.heading === `Repository ${e.repoId}`))
      reasons.push("clear: the repository is still listed after Clear");
    if (after.empty !== true) reasons.push("clear: the page does not say that no indexes are stored");
  }

  return {
    ok: reasons.length === 0,
    reasons,
    observed: {
      offer: flow.offer?.map(sameCard) ?? null,
      jobEnded: flow.jobEnded?.map(sameCard) ?? null,
      definitionCards: flow.definitionCards?.map(sameCard) ?? null,
      openUrl: flow.openUrl ?? null,
      backUrl: flow.backUrl ?? null,
      usages: flow.usages ?? null,
      dashboard: flow.dashboard ?? null,
      afterClear: flow.afterClear ?? null,
    },
  };
}
