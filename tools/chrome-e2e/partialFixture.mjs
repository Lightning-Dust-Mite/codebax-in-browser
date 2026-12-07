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
 * The page text after a definition click on a file of a partial index: the partial-index message, never a hit, never "No definition
 * found" and never an offer to index (the snapshot is stored, so it is not "not indexed").
 */
export function judgePartialClickText(text) {
  const reasons = [];
  if (!text.includes("Not found in this version's partial index."))
    reasons.push("the partial-index message is not shown");
  if (/Go to definition is unavailable/.test(text))
    reasons.push("the generic unavailable message is shown: the worker's incomplete reply was not recognised");
  if (/No definition found/i.test(text))
    reasons.push('"No definition found" is shown: a miss in a partial index proves nothing');
  if (/not indexed/i.test(text)) reasons.push('"not indexed" is shown: the partial entry must not re-offer indexing');
  return { ok: reasons.length === 0, reasons };
}

/** Requests of the click window that would be egress or an unexpected download: only the worker's fixture API answers are expected. */
export function unexpectedPartialRequests(apiLog, since) {
  return apiLog.slice(since).filter((r) => r.answered !== true || /tarball|zipball|codeload|\.tar|\.zip/i.test(r.url));
}

/**
 * The page text after a definition click on a Tier A token of the tagged partial fixture, switch ON (CIB-97, ADR-0016 section 6): the
 * partial-index label naming the definition's file and line, an Open and a Dismiss action, and nothing that claims a complete answer.
 */
export function judgeTierALabel(text, { path, line }) {
  const reasons = [];
  if (!text.includes(`Partial index: definition at ${path}, line ${line}.`))
    reasons.push(`the label "Partial index: definition at ${path}, line ${line}." is not shown`);
  if (!/Open/.test(text)) reasons.push("the Open action is not shown");
  if (!/Dismiss/.test(text)) reasons.push("the Dismiss action is not shown");
  if (/No definition found/i.test(text)) reasons.push('"No definition found" is shown');
  if (/not indexed/i.test(text)) reasons.push('"not indexed" is shown: the partial entry must not re-offer indexing');
  if (/Go to definition is unavailable/.test(text)) reasons.push("the generic unavailable message is shown");
  return { ok: reasons.length === 0, reasons };
}

/**
 * The worker's raw reply (a JSON string) for the Tier A fixture with the switch ON: `partial`, exactly the indexed-reply keys, the
 * displayed commit and path, `size` equal to the decoded bytes, and a shard with no external occurrence. `shard` is the decoded shard
 * (lib.mjs decodeShard) of the reply's data, or null when it did not decode.
 */
export function judgeTierARaw(raw, { sha, path }, byteLength, shard) {
  const reasons = [];
  let r = null;
  try {
    r = JSON.parse(raw);
  } catch {
    reasons.push("the raw reply is not JSON");
  }
  if (r !== null && typeof r === "object") {
    const keys = Object.keys(r).sort().join(",");
    if (keys !== "data,ok,path,sha,size,status") reasons.push(`the reply keys are ${keys}`);
    if (r.status !== "partial") reasons.push(`the reply status is ${JSON.stringify(r.status)}, not "partial"`);
    if (r.sha !== sha || r.path !== path) reasons.push("the reply does not name the displayed commit and path");
    if (r.size !== byteLength) reasons.push("size does not equal the decoded byte length");
  }
  if (shard === null) reasons.push("the shard did not decode");
  else if (shard.occurrences.some((o) => o.kind === "external"))
    reasons.push("the served shard holds an external occurrence");
  return { ok: reasons.length === 0, reasons };
}

/** Median and spread of timings (ms), for the informational index-time record (ADR-0016 section 6.2.3). */
export function summarizeTimes(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return sorted.length === 0
    ? { runs: 0 }
    : { runs: sorted.length, min: sorted[0], median: at(0.5), max: sorted[sorted.length - 1] };
}
