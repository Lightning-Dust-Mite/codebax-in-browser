// Unit tests of the pure helpers. Run with: node --test tools/chrome-e2e/harness.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { BODY, PROBES, parseProbeResult, probeSource } from "./egress.mjs";
import {
  classifyProbe,
  classifyUrl,
  decodeShard,
  guardDecision,
  isCspText,
  occurrenceAt,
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
