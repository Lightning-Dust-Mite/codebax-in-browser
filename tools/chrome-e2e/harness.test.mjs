// Unit tests of the pure helpers. Run with: node --test tools/chrome-e2e/harness.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import "./analyzerIsolation.test.mjs";
import "./closedPanel.test.mjs";
import "./extras.test.mjs";
import "./extras/chunkExecuted.test.mjs";
import "./live-canary/canary.test.mjs"; // the live canary's pure checks ride along (no workflow edit needed)
import "./live-canary/adapterCanary.test.mjs"; // CIB-44 adapter canary: offline checks only, no network
import "./live-canary/hydratedCanary.test.mjs"; // CIB-220 hydrated canary: offline checks only, no browser, no network
import "./noProxy.test.mjs"; // launch-arg hardening pin rides along (no workflow edit needed)
import "./optionsJourney.test.mjs"; // CIB-226 options-journey judges ride along (no workflow edit needed)
import "./productPath.test.mjs"; // CIB-20 product-path runner core rides along (no workflow edit needed)
import "./shots.test.mjs";
import "./storeQuota.test.mjs"; // CIB-30 quota-run helpers ride along (no workflow edit needed)
import "./extras-late/altClickLatency.test.mjs";
import "./extras-late/idleCost.test.mjs";
import "./extras-late/softNavFailClosed.test.mjs";
import "./extras-late/softNavigation.test.mjs";
import "./extras-late/wrongCommitFailClosed.test.mjs";
import "./partialFixture.test.mjs";
import "./ghLib.test.mjs"; // chrome-e2e.yml runs this file only: the fixture-phase helper tests ride along
import { ALLOWLIST_PROBES, BODY, isRejectedOutcome, PROBES, parseProbeResult, probeSource } from "./egress.mjs";
import {
  classifyAllowlisted,
  classifyProbe,
  classifyUrl,
  decodeShard,
  guardDecision,
  isCspText,
  matchingCspSignals,
  occurrenceAt,
  signalNamesDirective,
  summarizeEgress,
} from "./lib.mjs";

const ctx = { extensionId: "abcdefghijklmnopabcdefghijklmnop", fixtureOrigin: "http://127.0.0.1:4555" };

function shardBytes(paths, occ) {
  const pathBytes = new TextEncoder().encode(paths.join("\n"));
  const out = new Uint8Array(14 + pathBytes.length + occ.length * 25);
  const v = new DataView(out.buffer);
  out.set([0x43, 0x42, 0x58, 0x53, 1, 0]);
  v.setUint16(6, paths.length, true);
  v.setUint32(8, occ.length, true);
  v.setUint16(12, pathBytes.length, true);
  out.set(pathBytes, 14);
  let at = 14 + pathBytes.length;
  for (const o of occ) {
    [o.line, o.start, o.end, o.tPath, o.tLine, o.tStart].forEach((x, i) => {
      v.setUint32(at + 4 * i, x, true);
    });
    out[at + 24] = o.flags ?? 0;
    at += 25;
  }
  return out;
}

test("decodeShard reads definitions, external and abstain occurrences", () => {
  const s = decodeShard(
    shardBytes(
      ["a.ts", "b.ts"],
      [
        { line: 1, start: 9, end: 12, tPath: 1, tLine: 1, tStart: 16 },
        { line: 2, start: 0, end: 3, tPath: 0, tLine: 0, tStart: 0, flags: 2 },
        { line: 3, start: 0, end: 3, tPath: 0, tLine: 0, tStart: 0, flags: 1 },
      ],
    ),
  );
  assert.equal(s.file, "a.ts");
  assert.deepEqual(
    s.occurrences.map((o) => o.kind),
    ["definition", "external", "abstain"],
  );
  assert.deepEqual(s.occurrences[0].target, { path: "b.ts", line: 1, start: 16 });
  assert.equal(occurrenceAt(s, 1, 11)?.start, 9);
  assert.equal(occurrenceAt(s, 1, 12), undefined);
});

test("decodeShard refuses a shard whose length disagrees with its header", () => {
  const good = shardBytes(["a.ts"], [{ line: 1, start: 0, end: 1, tPath: 0, tLine: 1, tStart: 0 }]);
  assert.throws(() => decodeShard(good.subarray(0, good.length - 1)));
  assert.throws(() => decodeShard(new Uint8Array(20)));
});

test("classifyUrl allows only the extension, its blobs and the fixture server", () => {
  const allowed = [
    `chrome-extension://${ctx.extensionId}/offscreen.html`,
    `blob:chrome-extension://${ctx.extensionId}/1234`,
    "http://127.0.0.1:4555/ping",
    "data:text/plain,hi",
    "about:blank",
  ];
  for (const u of allowed) assert.equal(classifyUrl(u, ctx).allowed, true, u);
  const refused = [
    "https://codeload.github.com/o/r/tar.gz/abc",
    "https://example.com/",
    "http://127.0.0.1:4556/ping",
    "http://localhost:4555/ping",
    "chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/x.js",
    "blob:https://example.com/1234",
    "ws://127.0.0.1:9/x",
    "not a url",
  ];
  for (const u of refused) assert.equal(classifyUrl(u, ctx).allowed, false, u);
});

test("classifyUrl accepts chrome:// resources only on the browser's own UI targets", () => {
  assert.equal(classifyUrl("chrome://resources/js/load_time_data.js", ctx, "browser_ui").allowed, true);
  assert.equal(classifyUrl("chrome://resources/js/load_time_data.js", ctx, "page").allowed, false);
  assert.equal(classifyUrl("chrome://resources/js/load_time_data.js", ctx).allowed, false);
  for (const t of ["other", "worker", "service_worker", "background_page", "browser", "browser_ui2", ""])
    assert.deepEqual(
      classifyUrl("chrome://resources/x.js", ctx, t),
      { allowed: false, category: "prohibited-host" },
      t,
    );
  assert.deepEqual(classifyUrl("chrome://theme/colors.css", ctx, "browser_ui"), {
    allowed: true,
    category: "browser-internal-ui",
  });
});

test("classifyUrl accepts chrome-untrusted:// only on the browser's own UI targets", () => {
  const u = "chrome-untrusted://foo/x.js";
  assert.deepEqual(classifyUrl(u, ctx, "browser_ui"), { allowed: true, category: "browser-internal-ui" });
  for (const t of ["page", "other", "worker", "browser_ui2", ""])
    assert.deepEqual(classifyUrl(u, ctx, t), { allowed: false, category: "prohibited-host" }, t);
});

test("isCspText recognises Chrome's CSP console wording", () => {
  assert.equal(isCspText("Refused to evaluate a string as JavaScript because 'unsafe-eval' is not allowed"), true);
  assert.equal(isCspText("Loaded the extension"), false);
});

test("guardDecision records on a pull_request and never fails it", () => {
  for (const unchanged of [true, false]) {
    const d = guardDecision({ event: "pull_request", baseRef: "", unchanged });
    assert.deepEqual([d.guard, d.ok], ["recorded", true]);
  }
});

test("guardDecision enforces on a dispatch with base_ref and fails without one", () => {
  assert.deepEqual(
    [
      guardDecision({ event: "workflow_dispatch", baseRef: "feat", unchanged: true }).guard,
      guardDecision({ event: "workflow_dispatch", baseRef: "feat", unchanged: true }).ok,
    ],
    ["enforced", true],
  );
  assert.equal(guardDecision({ event: "workflow_dispatch", baseRef: "feat", unchanged: false }).ok, false);
  assert.equal(guardDecision({ event: "workflow_dispatch", baseRef: "", unchanged: true }).ok, false);
});

test("classifyProbe judges by server hits, not by failure", () => {
  assert.equal(classifyProbe({ expected: "gap", hits: 1, cspSignals: 0 }), "LEAK_OBSERVED_GAP");
  assert.equal(classifyProbe({ expected: "gap", hits: 2, cspSignals: 3 }), "LEAK_OBSERVED_GAP");
  assert.equal(classifyProbe({ expected: "enforced", hits: 1, cspSignals: 0 }), "UNEXPECTED_REACH_OF_ENFORCED_PROBE");
  assert.equal(classifyProbe({ expected: "gap", hits: 0, cspSignals: 1 }), "NOT_REACHED_WITH_CSP_SIGNAL");
  assert.equal(classifyProbe({ expected: "enforced", hits: 0, cspSignals: 0 }), "NOT_REACHED_NO_SIGNAL");
});

test("summarizeEgress never reports containment and ranks unexpected reach above a gap", () => {
  const v = (verdict) => ({ verdict });
  assert.equal(summarizeEgress([v("LEAK_OBSERVED_GAP"), v("NOT_REACHED_NO_SIGNAL")]), "MEASURED_GAP");
  assert.equal(summarizeEgress([v("LEAK_OBSERVED_GAP"), v("UNEXPECTED_REACH_OF_ENFORCED_PROBE")]), "UNEXPECTED_REACH");
  assert.equal(summarizeEgress([v("NOT_REACHED_WITH_CSP_SIGNAL")]), "NO_LEAK_OBSERVED_NOT_A_CONTAINMENT_CLAIM");
});

test("every probe has a distinct path and builds a syntactically valid source for its URL", () => {
  assert.equal(new Set(PROBES.map((p) => p.path)).size, PROBES.length);
  assert.deepEqual(
    PROBES.map((p) => p.id),
    ["fetch", "xhr", "websocket", "eventsource", "fontface", "importscripts", "nested-worker"],
  );
  for (const p of PROBES) {
    const url = `${p.ws ? "ws" : "http"}://127.0.0.1:1${p.path}`;
    const src = probeSource(p, url);
    assert.ok(src.includes(JSON.stringify(url)));
    assert.doesNotThrow(() => new Function(`return ${src}`));
  }
});

test("classifyProbe never treats a probe that did not run as clean", () => {
  assert.equal(classifyProbe({ expected: "gap", hits: 0, cspSignals: 0 }), "NOT_REACHED_NO_SIGNAL");
  assert.equal(classifyProbe({ expected: "gap", hits: 0, cspSignals: 0, ran: false }), "PROBE_DID_NOT_RUN");
  assert.equal(
    classifyProbe({ expected: "enforced", hits: 0, cspSignals: 2, ran: true }),
    "NOT_REACHED_WITH_CSP_SIGNAL",
  );
  assert.equal(classifyProbe({ expected: "gap", hits: 1, cspSignals: 0, ran: false }), "LEAK_OBSERVED_GAP");
});

test("summarizeEgress reports incomplete for no probes or a probe that did not run", () => {
  assert.equal(summarizeEgress([]), "PROBES_INCOMPLETE");
  assert.equal(
    summarizeEgress([{ verdict: "NOT_REACHED_NO_SIGNAL" }, { verdict: "PROBE_DID_NOT_RUN" }]),
    "PROBES_INCOMPLETE",
  );
  assert.equal(
    summarizeEgress([{ verdict: "LEAK_OBSERVED_GAP" }, { verdict: "PROBE_DID_NOT_RUN" }]),
    "PROBES_INCOMPLETE",
  );
});

test("every probe id has a body that uses its own API", () => {
  const token = {
    fetch: "fetch(",
    xhr: "XMLHttpRequest",
    websocket: "WebSocket",
    eventsource: "EventSource",
    fontface: "FontFace",
    importscripts: "importScripts",
    "nested-worker": "new Worker",
  };
  for (const p of PROBES) {
    assert.ok(typeof BODY[p.id] === "string" && BODY[p.id].length > 0, `no body for ${p.id}`);
    assert.ok(BODY[p.id].includes(token[p.id]), `${p.id} body lacks ${token[p.id]}`);
    assert.equal(typeof p.api, "string", `${p.id} has no api name`);
    assert.ok(probeSource(p, "http://127.0.0.1:1/x").includes(JSON.stringify(p.api)));
  }
  assert.deepEqual(Object.keys(BODY).sort(), PROBES.map((p) => p.id).sort());
});

test("parseProbeResult: missing api, timeout and garbage did not run; a blocked call did", () => {
  const r = (api, outcome) => parseProbeResult(JSON.stringify({ api, outcome }));
  assert.equal(r("undefined", "api missing").ran, false);
  assert.equal(r("function", "timeout").ran, false);
  assert.equal(parseProbeResult("harness error: x").ran, false);
  assert.deepEqual(r("function", "threw SecurityError: x"), { ran: true, outcome: "threw SecurityError: x" });
});

test("an expected-blocked probe that reaches the server is UNEXPECTED_REACH, whatever else was seen", () => {
  assert.equal(classifyProbe({ expected: "blocked", hits: 1, cspSignals: 3 }), "UNEXPECTED_REACH_OF_ENFORCED_PROBE");
  assert.equal(
    classifyProbe({ expected: "blocked", hits: 1, cspSignals: 0, ran: false }),
    "UNEXPECTED_REACH_OF_ENFORCED_PROBE",
  );
  assert.equal(summarizeEgress([{ verdict: "UNEXPECTED_REACH_OF_ENFORCED_PROBE" }]), "UNEXPECTED_REACH");
});

test("an expected-blocked probe needs a rejection and a CSP signal, except where the block is not a CSP check", () => {
  const base = { expected: "blocked", hits: 0, ran: true };
  assert.equal(classifyProbe({ ...base, cspSignals: 1 }), "BLOCKED_WITH_CSP_SIGNAL");
  assert.equal(classifyProbe({ ...base, cspSignals: 0 }), "BLOCKED_NO_CSP_SIGNAL");
  assert.equal(classifyProbe({ ...base, cspSignals: 0, requireCspSignal: false }), "BLOCKED_BY_NON_CSP_RULE");
  assert.equal(classifyProbe({ ...base, cspSignals: 4, rejected: false }), "NOT_REJECTED_IN_WORKER");
  assert.equal(classifyProbe({ ...base, cspSignals: 1, ran: false }), "PROBE_DID_NOT_RUN");
});

test("summarizeEgress is clean only when every probe is blocked, and still never a containment claim", () => {
  const v = (verdict) => ({ verdict });
  const ok = [v("BLOCKED_WITH_CSP_SIGNAL"), v("BLOCKED_BY_NON_CSP_RULE")];
  assert.equal(summarizeEgress(ok), "BLOCKED_PROBES_OBSERVED_NOT_A_CONTAINMENT_CLAIM");
  assert.equal(summarizeEgress([...ok, v("BLOCKED_NO_CSP_SIGNAL")]), "BLOCK_NOT_EXPLAINED");
  assert.equal(summarizeEgress([...ok, v("NOT_REJECTED_IN_WORKER")]), "BLOCK_NOT_EXPLAINED");
  assert.equal(summarizeEgress([...ok, v("PROBE_DID_NOT_RUN")]), "PROBES_INCOMPLETE");
  assert.equal(summarizeEgress([...ok, v("LEAK_OBSERVED_GAP")]), "MEASURED_GAP");
  assert.doesNotMatch(summarizeEgress(ok), /^(CONTAINED|SAFE|PASS)/);
});

test("every E1 worker probe is expected blocked and names the directives its signal may carry", () => {
  for (const p of PROBES) {
    assert.equal(p.expected, "blocked", p.id);
    assert.ok(Array.isArray(p.directives) && p.directives.length > 0, p.id);
  }
  // Only the cross-origin Worker probe is judged without a CSP signal (the same-origin rule throws first; seen on Chrome 158).
  assert.deepEqual(
    PROBES.filter((p) => !p.requireCspSignal).map((p) => p.id),
    ["nested-worker"],
  );
  assert.deepEqual(
    ALLOWLIST_PROBES.map((a) => new URL(a.url).host),
    ["codeload.github.com", "api.github.com"],
  );
});

test("signalNamesDirective counts a signal only when it names an accepted directive", () => {
  const conn = ["connect-src", "default-src"];
  const sig = (channel, detail) => ({ channel, phase: "p", targetId: "t", detail });
  assert.equal(signalNamesDirective(sig("network-blocked-csp", {}), conn), true);
  assert.equal(signalNamesDirective(sig("audits", { violatedDirective: "connect-src" }), conn), true);
  assert.equal(signalNamesDirective(sig("audits", { violatedDirective: "script-src" }), conn), false);
  assert.equal(signalNamesDirective(sig("audits", {}), conn), false);
  assert.equal(
    signalNamesDirective(
      sig("log", {
        text: "Refused to connect to 'http://127.0.0.1:1/x' because it violates the following Content Security Policy directive: \"default-src 'none'\".",
      }),
      conn,
    ),
    true,
  );
  assert.equal(signalNamesDirective(sig("log", { text: "unrelated message about connect-src" }), conn), false);
  assert.equal(
    signalNamesDirective(sig("dom-securitypolicyviolation", { effectiveDirective: "font-src" }), conn),
    false,
  );
  assert.equal(signalNamesDirective(sig("unknown-channel", { violatedDirective: "connect-src" }), conn), false);
});

test("matchingCspSignals is scoped to one phase and one target", () => {
  const vs = [
    { channel: "network-blocked-csp", phase: "a", targetId: "t1", detail: {} },
    { channel: "network-blocked-csp", phase: "b", targetId: "t1", detail: {} },
    { channel: "network-blocked-csp", phase: "a", targetId: "t2", detail: {} },
  ];
  assert.equal(matchingCspSignals(vs, { phase: "a", targetId: "t1", directives: ["connect-src"] }).length, 1);
  assert.equal(matchingCspSignals(vs, { phase: "c", targetId: "t1", directives: ["connect-src"] }).length, 0);
});

test("isRejectedOutcome treats only a success path as not rejected, and never a hang or a missing API", () => {
  for (const o of ["resolved opaque", "loaded 200", "open", "executed", "worker message", "status 200"])
    assert.equal(isRejectedOutcome(o), false, o);
  for (const o of ["timeout", "api missing", "constructed, no event", "harness error: x"])
    assert.equal(isRejectedOutcome(o), false, o);
  for (const o of [
    "rejected TypeError",
    "error",
    "closed",
    "threw SecurityError: x",
    "error TypeError",
    "worker error event",
  ])
    assert.equal(isRejectedOutcome(o), true, o);
});

test("classifyAllowlisted: permitted means no CSP block and the resolver failure, anything else is not a pass", () => {
  const dns = "net::ERR_NAME_NOT_RESOLVED";
  assert.equal(
    classifyAllowlisted({ errorText: dns, blockedReason: null, cspSignals: 0 }),
    "PERMITTED_BY_CSP_DNS_FAILED_AS_EXPECTED",
  );
  assert.equal(classifyAllowlisted({ errorText: dns, blockedReason: "csp", cspSignals: 0 }), "UNEXPECTED_CSP_BLOCK");
  assert.equal(classifyAllowlisted({ errorText: dns, blockedReason: null, cspSignals: 1 }), "UNEXPECTED_CSP_BLOCK");
  assert.equal(classifyAllowlisted({ errorText: undefined, blockedReason: null, cspSignals: 0 }), "INCONCLUSIVE");
  assert.equal(
    classifyAllowlisted({ errorText: "net::ERR_FAILED", blockedReason: null, cspSignals: 0 }),
    "INCONCLUSIVE",
  );
});
