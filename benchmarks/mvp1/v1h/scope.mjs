// Scope limits written into every output JSON (scope_limits[]). A result of this harness is only ever a statement about THIS setup.
export const SCOPE_LIMITS = [
  "Index is a regex-built shard of unique definitions per file, padded to >= 1500 entries; not the product indexer, not per-snapshot lazy shards.",
  "`correct` (the highlighted line equals the definition line) is judged against the harness's own regex index, the same source as the shard: circular. It checks plumbing, not indexer accuracy.",
  "Headline tokens are single-candidate, locally defined names; no ambiguous names, no imported or cross-file symbols. The aux_multi_candidate and aux_no_definition probes are a handful of clicks, outside every headline statistic.",
  "One machine, one OS, one Chromium build, one display; refresh rate and devicePixelRatio are recorded, not controlled.",
  "Soft navigation is triggered by a programmatic click on a link (file-tree link or injected anchor), not a human click; soft_effective records whether the document was really not reloaded.",
  "Timing starts at the pointerdown event timeStamp, not at click/mouseup, and ends two animation frames after the result is applied (floor ~33 ms at 60 Hz). CDP dispatches mouseMoved, mousePressed and mouseReleased back-to-back (no human dwell), so the release and CDP traffic can land inside the timed region. The harness waits 600 ms before polling for the result, so polling does not run inside the timed region of normal clicks.",
  "Samples are dependent: repeated clicks hit the same pages, tokens and warmed browser/GitHub caches. Only the first click after each navigation is treated as cold; navigations to the same file repeat, so even cold samples are not fully independent. P99 is never reported for dependent groups.",
  "Variant A cold means the service worker restarted after the idle wait; the harness does not control Chromium's idle termination. See sw_woke and cold_after_sw_idle_variant_A.",
  "Pages are real github.com blob pages at pinned commit SHAs; branch-name URLs (e.g. /blob/main/...) are out of scope: the probe refuses them (no-sha-in-url) rather than resolving a ref to a SHA.",
  "The page is driven over raw CDP input events in a headed window; occluded or unfocused windows are detected via per-click visibility/focus and block the gate, but are not prevented.",
];
