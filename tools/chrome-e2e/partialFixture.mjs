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

/**
 * CIB-99: the extension's message cards in a `DOM.getDocument({ pierce: true })` tree: every DIV that is a direct child of BODY with a
 * shadow root, open or closed (the indexing view is open, the partial Open notice is closed). `visible` is false for a button carrying the
 * `hidden` attribute (the view hides, never removes, the buttons it does not offer).
 * @param {any} root a DOM.getDocument result's `root`
 * @returns {{ mode: string, text: string, buttons: { label: string, nodeId: number, visible: boolean }[] }[]}
 */
export function cardsFromTree(root) {
  const light = (n) => [...(n?.children ?? []), ...(n?.contentDocument ? [n.contentDocument] : [])];
  const findBody = (n) => {
    if (n === null || typeof n !== "object") return null;
    if (n.nodeName === "BODY") return n;
    for (const k of light(n)) {
      const f = findBody(k);
      if (f !== null) return f;
    }
    return null;
  };
  const cards = [];
  const body = findBody(root);
  if (body === null) return cards;
  for (const host of light(body)) {
    if (host.nodeName !== "DIV") continue;
    for (const sr of host.shadowRoots ?? []) {
      const card = { mode: sr.shadowRootType, text: [], buttons: [] };
      const walk = (n) => {
        if (n === null || typeof n !== "object" || n.nodeName === "STYLE") return;
        if (n.nodeType === 3 && typeof n.nodeValue === "string" && n.nodeValue.trim() !== "")
          card.text.push(n.nodeValue.trim());
        if (n.nodeName === "BUTTON") {
          const a = n.attributes ?? [];
          card.buttons.push({
            nodeId: n.nodeId,
            label: (n.children ?? []).map((c) => (typeof c.nodeValue === "string" ? c.nodeValue : "")).join(""),
            visible: !a.some((v, i) => i % 2 === 0 && v === "hidden"),
          });
          return; // a button's label is its own field, not card text
        }
        for (const k of light(n)) walk(k);
      };
      walk(sr);
      cards.push({ mode: card.mode, text: card.text.join(" | "), buttons: card.buttons });
    }
  }
  return cards;
}

export const PARTIAL_SENTENCE = "Partial index: definitions are shown only where verified.";
const shown = (card) => card.buttons.filter((b) => b.visible).map((b) => b.label);

/** The idle indexing view offered for an unindexed commit: Start and Dismiss, nothing about a finished job. */
export function judgeIndexOffer(cards) {
  const reasons = [];
  const view = cards.find((c) => /Start indexing|Try again/.test(c.buttons.map((b) => b.label).join(" ")));
  if (view === undefined) reasons.push("the indexing view is not mounted");
  else {
    const b = shown(view);
    if (!b.includes("Start indexing")) reasons.push(`Start indexing is not offered (visible: ${JSON.stringify(b)})`);
    if (!b.includes("Dismiss")) reasons.push(`Dismiss is not offered (visible: ${JSON.stringify(b)})`);
    if (b.includes("Cancel")) reasons.push("Cancel is offered with no job");
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * The view of a job that ended in a partial index: the plain sentence (no false claim of skipped files), Dismiss as the ONLY visible button
 * (no Start or Try again: ADR-0007 A9; no Cancel), and nothing else on the page's message slot.
 */
export function judgeFinishedIndex(cards) {
  const reasons = [];
  if (cards.length !== 1) reasons.push(`${cards.length} message cards, expected exactly 1`);
  const view = cards.find((c) => c.text.includes("Partial index:"));
  if (view === undefined) reasons.push("the finished partial view is not shown");
  else {
    if (!view.text.includes(PARTIAL_SENTENCE)) reasons.push(`the sentence is not "${PARTIAL_SENTENCE}": ${view.text}`);
    if (/skipped/i.test(view.text)) reasons.push("the text claims skipped files");
    const b = shown(view);
    if (JSON.stringify(b) !== JSON.stringify(["Dismiss"]))
      reasons.push(`visible buttons are ${JSON.stringify(b)}, expected only Dismiss (no re-offer: A9)`);
  }
  return { ok: reasons.length === 0, reasons };
}

/** No message card is left (a dismissed view is removed, not hidden). */
export function judgeNoCards(cards) {
  return {
    ok: cards.length === 0,
    reasons:
      cards.length === 0
        ? []
        : [`${cards.length} card(s) still shown: ${JSON.stringify(cards.map((c) => c.text.slice(0, 80)))}`],
  };
}

/**
 * The card after the very next gesture on the same page (no reload) once the index finished: the job's finished view is gone and the
 * result is shown instead. `on` is the Tier A switch: ON shows the labelled hit with Open and Dismiss, OFF the plain partial-index message.
 */
export function judgeNextClickResult(cards, { on, path, line }) {
  const reasons = [];
  const all = cards.map((c) => c.text).join(" | ");
  if (cards.length !== 1) reasons.push(`${cards.length} message cards, expected exactly 1`);
  if (all.includes("definitions are shown only where verified"))
    reasons.push("the finished index view is still shown (it held the slot against the result)");
  if (/not indexed|Index this version/i.test(all))
    reasons.push('"not indexed" is shown: the held answer was not replaced');
  if (on) {
    const j = judgeTierALabel(`${all} ${cards.flatMap((c) => shown(c)).join(" ")}`, { path, line });
    reasons.push(...j.reasons);
  } else if (!all.includes("Not found in this version's partial index."))
    reasons.push("the partial-index message is not shown");
  return { ok: reasons.length === 0, reasons };
}
