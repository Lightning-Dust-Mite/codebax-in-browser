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
 * Does one recorded violation count as a CSP signal for a probe? `v` is an entry of the harness's violation list ({ channel, phase,
 * targetId, detail }). A Network.loadingFailed with blockedReason "csp" carries no directive and counts. An Audits CSP issue and the
 * DOM event count only when the directive they name is one of `directives`; the console-style text channels count when their text names
 * one (Chrome writes `Refused to connect ... directive: "default-src 'none'"`, so a fallback directive is accepted).
 */
export function signalNamesDirective(v, directives) {
  const d = v.detail ?? {};
  const names = (text) => directives.some((x) => String(text ?? "").includes(x));
  switch (v.channel) {
    case "network-blocked-csp":
      return true;
    case "audits":
      return names(d.violatedDirective ?? d.effectiveDirective);
    case "dom-securitypolicyviolation":
      return names(d.effectiveDirective ?? d.violatedDirective);
    case "console":
    case "log":
    case "runtime-console":
    case "runtime-exception":
      return isCspText(d.text) && names(d.text);
    default:
      return false;
  }
}

/** The CSP signals of one probe: violations on its target in its phase that name an accepted directive. */
export function matchingCspSignals(violations, { phase, targetId, directives }) {
  return violations.filter((v) => v.phase === phase && v.targetId === targetId && signalNamesDirective(v, directives));
}

/**
 * Verdict for one egress probe, judged ONLY by what reached the reachable 127.0.0.1 fixture server (`hits`), by whether the probe was
 * rejected inside the worker (`rejected`) and by CSP signals seen on the probing target while the probe ran (`cspSignals`). A failed
 * request is never evidence of blocking here: the resolver rule `MAP * ~NOTFOUND` makes every external fetch fail whatever the CSP says,
 * so probes target the reachable server instead.
 * `expected`: "gap" (a measured hole), "blocked" (a CSP directive or the same-origin rule must stop it; a hit FAILS), or the legacy
 * "enforced" (a hit fails; a miss is NOT_REACHED_*).
 */
export function classifyProbe({ expected, hits, cspSignals, ran = true, rejected = true, requireCspSignal = true }) {
  if (hits >= 1) return expected === "gap" ? "LEAK_OBSERVED_GAP" : "UNEXPECTED_REACH_OF_ENFORCED_PROBE";
  if (!ran) return "PROBE_DID_NOT_RUN"; // zero hits from a probe that never ran proves nothing
  if (expected === "blocked") {
    if (!rejected) return "NOT_REJECTED_IN_WORKER";
    if (cspSignals >= 1) return "BLOCKED_WITH_CSP_SIGNAL";
    return requireCspSignal ? "BLOCKED_NO_CSP_SIGNAL" : "BLOCKED_BY_NON_CSP_RULE";
  }
  return cspSignals >= 1 ? "NOT_REACHED_WITH_CSP_SIGNAL" : "NOT_REACHED_NO_SIGNAL";
}

/** Verdict for a request to an ALLOWLISTED host: CSP must not block it; the resolver rule is what fails it in the hosted job. */
export function classifyAllowlisted({ errorText, blockedReason, cspSignals }) {
  if (blockedReason === "csp" || cspSignals >= 1) return "UNEXPECTED_CSP_BLOCK";
  if (errorText === "net::ERR_NAME_NOT_RESOLVED") return "PERMITTED_BY_CSP_DNS_FAILED_AS_EXPECTED";
  return "INCONCLUSIVE";
}

const BLOCKED_OK = new Set(["BLOCKED_WITH_CSP_SIGNAL", "BLOCKED_BY_NON_CSP_RULE"]);

/** Overall status of an egress run. It is a measurement of these probes in one run; it is never a containment claim. */
export function summarizeEgress(probes) {
  if (probes.some((p) => p.verdict === "UNEXPECTED_REACH_OF_ENFORCED_PROBE")) return "UNEXPECTED_REACH";
  if (probes.length === 0 || probes.some((p) => p.verdict === "PROBE_DID_NOT_RUN")) return "PROBES_INCOMPLETE";
  if (probes.some((p) => p.verdict === "LEAK_OBSERVED_GAP")) return "MEASURED_GAP";
  if (probes.some((p) => p.verdict === "NOT_REJECTED_IN_WORKER" || p.verdict === "BLOCKED_NO_CSP_SIGNAL"))
    return "BLOCK_NOT_EXPLAINED";
  if (probes.every((p) => BLOCKED_OK.has(p.verdict))) return "BLOCKED_PROBES_OBSERVED_NOT_A_CONTAINMENT_CLAIM";
  return "NO_LEAK_OBSERVED_NOT_A_CONTAINMENT_CLAIM";
}

/**
 * Phases in which the analyzer runs on the product path: the TS analysis (`offscreen-create`, `analysis`) and every Python phase that starts
 * or runs an analysis job (`python-analysis-N`, `python-analysis-after-cancel`, `python-cancel`, `python-cancel-busy`; the cancel phases start a
 * real job). Excluded on purpose: `python-lifecycle` (an assertion on the document lease, no new job), `python-after-negative-control` and
 * `python-worker-negative-control` (aftermath and the deliberate probe), and the egress and control phases.
 */
export const ANALYZER_PHASES = (phase) =>
  phase === "offscreen-create" ||
  phase === "analysis" ||
  /^python-analysis-(\d+|after-cancel)$/.test(phase) ||
  phase === "python-cancel" ||
  phase === "python-cancel-busy";

const TELEMETRY_HINT = /(telemetry|analytics|beacon|sentry|segment|mixpanel|posthog|gtag|collect)/i;
// "browser-internal-ui": the headed browser's own omnibox/tab-strip WebUI (chrome:// on a browser_ui target, which classifyUrl allows nowhere else); not the analyzer.
const ANALYZER_ALLOWED = new Set(["extension", "extension-blob", "non-network", "browser-internal-ui"]);

/**
 * V2 / ADR-0002 "analyzer network isolation": judge only the requests seen during the analyzer phases on every target except the
 * service worker (which legitimately downloads the snapshot from the fixture). `entries` are the classified network-log rows
 * ({phase, targetType, url, category}). Stricter than the whole-run verdict: here even the local fixture server is a violation, because
 * the analyzer context must not reach any server. An observer that saw nothing is NOT_VERIFIED, never PASS.
 */
export function analyzerIsolation(entries) {
  const scope = entries.filter((e) => ANALYZER_PHASES(e.phase) && e.targetType !== "service_worker");
  const violations = scope.filter((e) => !ANALYZER_ALLOWED.has(e.category));
  const telemetry = scope.filter((e) => TELEMETRY_HINT.test(e.url) && !ANALYZER_ALLOWED.has(e.category));
  // The browser's own UI is tolerated but is not evidence about the analyzer: it never counts as an observation.
  const observed = scope.filter((e) => e.category !== "browser-internal-ui").length;
  const verdict = violations.length > 0 ? "FAIL" : observed === 0 ? "NOT_VERIFIED" : "PASS";
  return {
    verdict,
    observed,
    browserUiIgnored: scope.length - observed,
    violations: violations.slice(0, 10),
    telemetry: telemetry.length,
  };
}
