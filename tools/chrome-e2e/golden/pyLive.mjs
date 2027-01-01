// Pure judge of the live Python journey (GJ-PY-JOURNEY-001, CIB-45) on a real public repository at a pinned commit. EXPERIMENTAL Python:
// a PASS here is one observed journey on one repository, never an accuracy or support claim. Input is the flow g2.mjs recorded in a real
// Chrome for Testing; `e` is PY_EXPECT.g2 (literals written from the repository text at the pinned commit). Like judge.mjs: { ok, reasons,
// observed }; a null field was not observed and a mandatory null is a FAIL, except the two steps that follow the usages panel (the
// same-file row press and the product Back chip it leaves): a step the run never got to observe is NOT_VERIFIED (`notVerified`, never PASS,
// and not a FAIL either, because nothing contradicted the product); a step that ran and contradicted the product is a FAIL.

const sameCard = (c) => ({ text: c.text, shown: c.shown });

export function judgePyLive(flow, e) {
  const reasons = [];
  const notVerified = [];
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

  // the same-file row press (a scroll on the same page: no navigation, no reload, no #L in the URL) and the Back chip it leaves behind
  const rp = flow.rowPress;
  if (rp === null || rp === undefined) notVerified.push("row press: the usages row press was not observed");
  else if (rp.found !== true) reasons.push(`row press: the row "${e.rowPress.row}" was not found in the panel`);
  else if (rp.pressed !== true) notVerified.push("row press: the press was not delivered, so its effect is unknown");
  else {
    if (rp.reloaded !== false || rp.href !== e.startUrl)
      reasons.push(
        `row press: a same-file row must scroll, not navigate: URL ${rp.href ?? "not observed"}${rp.reloaded === false ? "" : " (the page reloaded)"}, expected ${e.startUrl}`,
      );
    if (rp.line?.rendered !== true) reasons.push(`row press: line ${e.rowPress.line} is not rendered after the press`);
    else if (rp.line.inView !== true)
      reasons.push(`row press: line ${e.rowPress.line} is not on screen after the press`);
    // a successful same-file jump pushes a position: no chip after a jump that scrolled is a product FAIL, not an unknown
    if (rp.chipText !== e.rowPress.chipText)
      reasons.push(
        `row press: the Back chip says ${JSON.stringify(rp.chipText ?? null)}, expected ${JSON.stringify(e.rowPress.chipText)} (line ${e.backChip.line})`,
      );
  }
  const bc = flow.backChip;
  if (bc === null || bc === undefined) notVerified.push("Back chip: the chip step was not observed");
  else if (bc.present !== true) reasons.push("Back chip: the chip was absent after a same-file row jump");
  else if (bc.pressed !== true) notVerified.push("Back chip: the press was not delivered, so its effect is unknown");
  else {
    if (bc.reloaded !== false || bc.href !== e.startUrl)
      reasons.push(
        `Back chip: the page URL after Back was ${bc.href ?? "not observed"}, expected ${e.startUrl}${bc.reloaded === false ? "" : " (the page reloaded)"}`,
      );
    if (bc.line?.rendered !== true || bc.line.inView !== true)
      reasons.push(`Back chip: line ${e.backChip.line} is not back on screen after Back`);
    if (bc.chipAfter !== false) reasons.push("Back chip: the chip still stays after it was used");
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
    ok: reasons.length === 0 && notVerified.length === 0,
    reasons,
    notVerified,
    observed: {
      offer: flow.offer?.map(sameCard) ?? null,
      jobEnded: flow.jobEnded?.map(sameCard) ?? null,
      definitionCards: flow.definitionCards?.map(sameCard) ?? null,
      openUrl: flow.openUrl ?? null,
      backUrl: flow.backUrl ?? null,
      usages: flow.usages ?? null,
      rowPress: flow.rowPress ?? null,
      backChip: flow.backChip ?? null,
      dashboard: flow.dashboard ?? null,
      afterClear: flow.afterClear ?? null,
    },
  };
}
