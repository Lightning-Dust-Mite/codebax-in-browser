// Pure judges for the partial-index variant of the hosted run (CIB-91, ADR-0007 addendum A1 to A8, ADR-0016 default policy). Kept out of
// run.mjs and ghPhase.mjs so they are unit-tested (harness.test.mjs) without a browser.

/**
 * The only fields a stored manifest has (ADR-0007 A1: the flag only, never a reason string). A Tier A build also stores the serving tag
 * `serving: 1` (ADR-0016 section 6.1): a number, never text.
 */
const RAW_MANIFEST_KEYS = [
  "bytes",
  "completeness",
  "createdAt",
  "id",
  "key",
  "lastUsed",
  "repoId",
  "serving",
  "shardCount",
  "state",
];

/** What the store holds after the plain fixture (complete) and the extends-a-package variant (partial) were analysed. */
export function judgePartialStore(r) {
  const reasons = [];
  if (r?.reply?.status !== "partial")
    reasons.push(`the analysis reply is ${JSON.stringify(r?.reply?.status)}, not "partial"`);
  if (r?.reply?.cached !== true) reasons.push("the partial index was not stored (reply.cached is not true)");
  if (!Array.isArray(r?.reply?.reasons) || !r.reply.reasons.includes("index-partial"))
    reasons.push(`the partial reason is ${JSON.stringify(r?.reply?.reasons)}, expected "index-partial"`);
  const all = r?.allEntries ?? [];
  const partial = all.filter((e) => e.completeness === "partial");
  if (partial.length !== 1) reasons.push(`${partial.length} partial manifests in the store, expected exactly 1`);
  if (all.filter((e) => e.completeness === "complete").length !== 1)
    reasons.push("the complete fixture is not the one complete entry (complete-index isolation)");
  const visible = r?.defaultEntries ?? [];
  if (visible.length !== 1 || visible[0]?.completeness !== "complete")
    reasons.push("the default listing is not exactly the complete entry: a partial entry is visible by default");
  if (r?.defaultRead !== "missing")
    reasons.push(`a default read of the partial entry answered ${JSON.stringify(r?.defaultRead)}, expected "missing"`);
  if (r?.partialRead !== "partial")
    reasons.push(`the opted-in read answered ${JSON.stringify(r?.partialRead)}, expected "partial"`);
  const raw = r?.rawPartialManifests ?? [];
  if (raw.length !== 1) reasons.push(`${raw.length} raw partial manifests, expected exactly 1`);
  for (const m of raw) {
    if (m.state !== "partial")
      reasons.push(
        `the raw state is ${JSON.stringify(m.state)}: an older build would accept anything but "partial" (downgrade guard)`,
      );
    if (JSON.stringify(m.keys) !== JSON.stringify(RAW_MANIFEST_KEYS))
      reasons.push(
        `the raw manifest keys are ${JSON.stringify(m.keys)}, expected ${JSON.stringify(RAW_MANIFEST_KEYS)}: only the flag may be stored`,
      );
    if (m.serving !== 1)
      reasons.push(
        `the serving tag is ${JSON.stringify(m.serving)}, expected 1: the Tier A fixture must be stored tagged`,
      );
    if (m.carriesReasonText === true)
      reasons.push("a stored manifest carries reason text (only the flag may be stored)");
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * The page text after a definition click on a file of a partial index: the existing unavailable message, never a hit, never "No definition
 * found" and never an offer to index (the snapshot is stored, so it is not "not indexed").
 */
export function judgePartialClickText(text) {
  const reasons = [];
  if (!/Go to definition is unavailable\./.test(text)) reasons.push("the unavailable message is not shown");
  if (/No definition found/i.test(text))
    reasons.push('"No definition found" is shown: a miss in a partial index proves nothing');
  if (/not indexed/i.test(text)) reasons.push('"not indexed" is shown: the partial entry must not re-offer indexing');
  return { ok: reasons.length === 0, reasons };
}

/** Requests of the click window that would be egress or an unexpected download: only the worker's fixture API answers are expected. */
export function unexpectedPartialRequests(apiLog, since) {
  return apiLog.slice(since).filter((r) => r.answered !== true || /tarball|zipball|codeload|\.tar|\.zip/i.test(r.url));
}
