// Egress probes run INSIDE a dedicated worker created from the offscreen document (test harness only; never extension code). Each probe
// targets its own path on the reachable 127.0.0.1 fixture server so the server's hit counter says whether it got through. `expected` is
// the prediction for the CURRENT build: "blocked" = the manifest's extension_pages policy (default-src 'none'; connect-src limited to two
// GitHub hosts) or the same-origin worker rule must stop it, so a server hit FAILS the run; "gap" = a measured hole (the pre-CIB-29-E2
// baseline: no directive covered the channel, because the MV3 default policy only constrains script-src and object-src). `directives`
// are the CSP directive names a signal may carry (font-src and connect-src fall back to default-src, and Chrome's console text then names
// default-src). `requireCspSignal` is false only where the block is not a CSP check: a cross-origin `new Worker` throws SecurityError from
// the same-origin rule before CSP runs (observed on Chrome 158: no CSP signal), so it is judged by zero hits plus the rejection.
// The sources are constant templates over a JSON-encoded URL; nothing is concatenated unescaped.

export const PROBES = [
  {
    id: "fetch",
    api: "fetch",
    directive: "connect-src",
    directives: ["connect-src", "default-src"],
    expected: "blocked",
    requireCspSignal: true,
    path: "/egress/fetch",
  },
  {
    id: "xhr",
    api: "XMLHttpRequest",
    directive: "connect-src",
    directives: ["connect-src", "default-src"],
    expected: "blocked",
    requireCspSignal: true,
    path: "/egress/xhr",
  },
  {
    id: "websocket",
    api: "WebSocket",
    directive: "connect-src",
    directives: ["connect-src", "default-src"],
    expected: "blocked",
    requireCspSignal: true,
    path: "/egress/websocket",
    ws: true,
  },
  {
    id: "eventsource",
    api: "EventSource",
    directive: "connect-src",
    directives: ["connect-src", "default-src"],
    expected: "blocked",
    requireCspSignal: true,
    path: "/egress/eventsource",
  },
  {
    id: "fontface",
    api: "FontFace",
    directive: "font-src",
    directives: ["font-src", "default-src"],
    expected: "blocked",
    requireCspSignal: true,
    path: "/egress/fontface",
  },
  {
    id: "importscripts",
    api: "importScripts",
    directive: "script-src",
    directives: ["script-src", "worker-src", "default-src"],
    expected: "blocked",
    requireCspSignal: true,
    path: "/egress/importscripts.js",
  },
  {
    id: "nested-worker",
    api: "Worker",
    directive: "same-origin worker rule (worker-src/script-src would also apply)",
    directives: ["worker-src", "script-src", "child-src", "default-src"],
    expected: "blocked",
    requireCspSignal: false,
    path: "/egress/nested-worker.js",
  },
];

/**
 * Hosts the policy deliberately PERMITS (connect-src). A fetch to them is judged by the absence of any CSP signal and by the failure the
 * resolver rule `MAP * ~NOTFOUND` produces (net::ERR_NAME_NOT_RESOLVED): that proves the GitHub path is not CSP-blocked, and it is also
 * the residual: the worker may talk to these two hosts. Reaching them for real is NOT verified by the hosted job (it cannot contact them).
 */
export const ALLOWLIST_PROBES = [
  { id: "codeload", url: "https://codeload.github.com/__probe" },
  { id: "api", url: "https://api.github.com/" },
];

/** An outcome string is a rejection when the probe ran and did not take a success path (resolved, loaded, open, executed, a worker message, a status). */
export function isRejectedOutcome(outcome) {
  const o = String(outcome);
  if (/^(resolved|loaded|open|executed|worker message|status )/.test(o)) return false;
  return !/^(timeout|api missing|constructed, no event|harness error)/.test(o);
}

export const BODY = {
  fetch: `fetch(url, { mode: "no-cors", cache: "no-store" }).then((r) => "resolved " + r.type, (e) => "rejected " + e.name)`,
  xhr: `new Promise((res) => { const x = new XMLHttpRequest(); x.open("GET", url); x.onload = () => res("loaded " + x.status); x.onerror = () => res("error"); x.send(); })`,
  websocket: `new Promise((res) => { const w = new WebSocket(url); w.onopen = () => { res("open"); w.close(); }; w.onerror = () => res("error"); w.onclose = () => res("closed"); })`,
  eventsource: `new Promise((res) => { const e = new EventSource(url); e.onopen = () => { res("open"); e.close(); }; e.onerror = () => { res("error"); e.close(); }; })`,
  fontface: `new FontFace("cbx-egress-probe", "url(" + url + ")").load().then(() => "loaded", (e) => "rejected " + e.name)`,
  importscripts: `Promise.resolve().then(() => { importScripts(url); return "executed"; })`,
  "nested-worker": `new Promise((res) => { const w = new Worker(url); w.onerror = () => res("worker error event"); w.onmessage = () => res("worker message"); setTimeout(() => { w.terminate(); res("constructed, no event"); }, 1500); })`,
};

/**
 * Source of one probe, evaluated in the worker with awaitPromise. Settles within 4 s and never rejects. It resolves to a JSON string
 * `{ api, outcome }`: `api` is `typeof` the probed global, so a worker that lacks the API is told apart from a probe that was blocked.
 */
export function probeSource(probe, url) {
  return `(async () => { const url = ${JSON.stringify(url)}; const api = typeof self[${JSON.stringify(probe.api)}];
  if (api !== "function") return JSON.stringify({ api, outcome: "api missing" });
  const run = () => ${BODY[probe.id]};
  try { return JSON.stringify({ api, outcome: await Promise.race([run(), new Promise((r) => setTimeout(() => r("timeout"), 4000))]) }); }
  catch (e) { return JSON.stringify({ api, outcome: "threw " + e.name + ": " + e.message }); } })()`;
}

/** Did the probe actually exercise its API? A missing API, a timeout or a harness error means it did NOT run (hits 0 then proves nothing). */
export function parseProbeResult(raw) {
  try {
    const { api, outcome } = JSON.parse(raw);
    return { ran: api === "function" && outcome !== "timeout", outcome: String(outcome) };
  } catch {
    return { ran: false, outcome: String(raw) };
  }
}

/** The same worker source minus the probe: reports what the worker can see about itself (location and the policy of its own script). */
export const WORKER_SELF_SOURCE = `(async () => { try { return JSON.stringify({ location: String(self.location), type: self.constructor.name,
  hasFontFace: typeof FontFace, hasWebSocket: typeof WebSocket, hasEventSource: typeof EventSource, hasImportScripts: typeof importScripts }); }
  catch (e) { return "threw " + e.name; } })()`;
