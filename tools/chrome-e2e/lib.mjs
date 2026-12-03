// Pure helpers of the hosted real-Chrome verification: the independent shard decoder and the network and CSP classifiers.
// No I/O here, so node:test covers them without a browser (harness.test.mjs).

const MAGIC = [0x43, 0x42, 0x58, 0x53]; // "CBXS", the layout documented in apps/extension/src/defShard.ts
const FLAG_ABSTAIN = 1;
const FLAG_EXTERNAL = 2;

/**
 * Decode a definition shard written by the extension. Written from the documented layout, NOT imported from the extension, so a
 * writer/reader that agree on a wrong layout would still be noticed. Throws on a malformed shard.
 */
export function decodeShard(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 14 || MAGIC.some((b, i) => bytes[i] !== b)) throw new Error("bad shard magic or length");
  if (bytes[4] !== 1 || bytes[5] !== 0) throw new Error("unsupported shard version");
  const pathCount = v.getUint16(6, true);
  const n = v.getUint32(8, true);
  const pathLen = v.getUint16(12, true);
  if (bytes.length !== 14 + pathLen + n * 25) throw new Error("shard length disagrees with its header");
  const paths = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(14, 14 + pathLen)).split("\n");
  if (paths.length !== pathCount) throw new Error("shard path count disagrees with its path table");
  const occurrences = [];
  let at = 14 + pathLen;
  for (let i = 0; i < n; i++, at += 25) {
    const flags = bytes[at + 24];
    const kind = flags & FLAG_ABSTAIN ? "abstain" : flags & FLAG_EXTERNAL ? "external" : "definition";
    occurrences.push({
      line: v.getUint32(at, true),
      start: v.getUint32(at + 4, true),
      end: v.getUint32(at + 8, true),
      kind,
      target:
        kind === "definition"
          ? {
              path: paths[v.getUint32(at + 12, true)],
              line: v.getUint32(at + 16, true),
              start: v.getUint32(at + 20, true),
            }
          : null,
    });
  }
  return { file: paths[0], paths, occurrences };
}

/** The occurrence covering UTF-16 column `col` of `line`, or undefined. */
export function occurrenceAt(shard, line, col) {
  return shard.occurrences.find((o) => o.line === line && col >= o.start && col < o.end);
}

/**
 * Is a request URL allowed? Only the extension's own origin, blob URLs of it, and the local fixture server. `data:` and `about:` are
 * not network requests and are accepted but reported as their own category so they stay visible.
 */
export function classifyUrl(url, { extensionId, fixtureOrigin }, targetType = "") {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { allowed: false, category: "unparseable" };
  }
  // The headed browser's own WebUI (omnibox popup, tab strip) loads its resources from chrome:// URLs on a browser_ui target. That is
  // the browser's built-in UI, not a page and not the extension; it is reported under its own category and nowhere else accepted.
  if ((u.protocol === "chrome:" || u.protocol === "chrome-untrusted:") && targetType === "browser_ui")
    return { allowed: true, category: "browser-internal-ui" };
  if (u.protocol === "chrome-extension:")
    return u.host === extensionId
      ? { allowed: true, category: "extension" }
      : { allowed: false, category: "other-extension" };
  if (u.protocol === "blob:") {
    // `URL.origin` of a blob URL is only defined for web schemes, so the inner URL is parsed on its own.
    let inner = null;
    try {
      inner = new URL(u.pathname);
    } catch {
      // not a blob of a parseable URL: refused below
    }
    return inner?.protocol === "chrome-extension:" && inner.host === extensionId
      ? { allowed: true, category: "extension-blob" }
      : { allowed: false, category: "foreign-blob" };
  }
  if (u.protocol === "data:" || u.protocol === "about:") return { allowed: true, category: "non-network" };
  if ((u.protocol === "http:" || u.protocol === "ws:") && u.origin.replace(/^ws:/, "http:") === fixtureOrigin)
    return { allowed: true, category: "fixture-server" };
  return { allowed: false, category: "prohibited-host" };
}

/** A CSP violation seen on any channel, from the raw event shapes the harness collects. */
export function isCspText(text) {
  return /content security policy|refused to (?:evaluate|execute|load|connect|apply|create)|unsafe-eval|csp/i.test(
    String(text),
  );
}

/** Convert a decoded shard set into "from -> to" lines for the report. */
export function tableOf(shards) {
  const rows = [];
  for (const s of shards)
    for (const o of s.occurrences)
      rows.push({
        file: s.file,
        line: o.line,
        start: o.start,
        end: o.end,
        kind: o.kind,
        target: o.target === null ? null : `${o.target.path}:${o.target.line}:${o.target.start}`,
      });
  return rows;
}

/**
 * The same-tree guard. On a pull_request the run tests the PR head's OWN build, so a difference from the base is expected (any
 * extension PR has one): the trees are only recorded ("recorded"). A manual dispatch is an explicit stacked verification of the branch
 * named by `base_ref`, so there the extension, lockfile and workspace must equal the base's ("enforced"), and a missing base_ref fails.
 * `unchanged` is true when `git diff --quiet <base> HEAD -- apps/extension package.json pnpm-lock.yaml pnpm-workspace.yaml` is clean.
 */
export function guardDecision({ event, baseRef, unchanged }) {
  if (event !== "workflow_dispatch")
    return {
      guard: "recorded",
      ok: true,
      reason: "pull_request: head tree and base tree are recorded, a difference is not an error",
    };
  if (!baseRef)
    return { guard: "enforced", ok: false, reason: "workflow_dispatch without base_ref: nothing to verify against" };
  return unchanged
    ? { guard: "enforced", ok: true, reason: `extension, lockfile and workspace equal those of ${baseRef}` }
    : {
        guard: "enforced",
        ok: false,
        reason: `this branch changes the extension, lockfile or workspace relative to ${baseRef}`,
      };
}

/**
 * Verdict for one egress probe, judged ONLY by what reached the reachable 127.0.0.1 fixture server (`hits`) and by CSP signals seen
 * on the probing target while the probe ran (`cspSignals`). A failed request is never evidence of blocking here: the resolver rule
 * `MAP * ~NOTFOUND` makes every external fetch fail whatever the CSP says, so probes target the reachable server instead.
 * `expected` is what the CURRENT build is predicted to do: "gap" (no directive covers it) or "enforced" (a directive should block it).
 */
export function classifyProbe({ expected, hits, cspSignals, ran = true }) {
  if (hits >= 1) return expected === "gap" ? "LEAK_OBSERVED_GAP" : "UNEXPECTED_REACH_OF_ENFORCED_PROBE";
  if (!ran) return "PROBE_DID_NOT_RUN"; // zero hits from a probe that never ran proves nothing
  return cspSignals >= 1 ? "NOT_REACHED_WITH_CSP_SIGNAL" : "NOT_REACHED_NO_SIGNAL";
}

/** Overall status of an egress run. It is a measurement of these probes in one run; it is never a containment claim. */
export function summarizeEgress(probes) {
  if (probes.some((p) => p.verdict === "UNEXPECTED_REACH_OF_ENFORCED_PROBE")) return "UNEXPECTED_REACH";
  if (probes.length === 0 || probes.some((p) => p.verdict === "PROBE_DID_NOT_RUN")) return "PROBES_INCOMPLETE";
  if (probes.some((p) => p.verdict === "LEAK_OBSERVED_GAP")) return "MEASURED_GAP";
  return "NO_LEAK_OBSERVED_NOT_A_CONTAINMENT_CLAIM";
}
