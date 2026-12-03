// Egress probes run INSIDE a dedicated worker created from the offscreen document (test harness only; never extension code). Each probe
// targets its own path on the reachable 127.0.0.1 fixture server so the server's hit counter says whether it got through. `expected` is
// the prediction for the CURRENT build: "gap" = no CSP directive covers the channel today (connect-src and font-src fall back to nothing
// because the MV3 default policy only constrains script-src and object-src), "enforced" = script-src or the same-origin worker rule
// should already stop it. The sources are constant templates over a JSON-encoded URL; nothing is concatenated unescaped.

export const PROBES = [
  { id: "fetch", directive: "connect-src", expected: "gap", path: "/egress/fetch" },
  { id: "xhr", directive: "connect-src", expected: "gap", path: "/egress/xhr" },
  { id: "websocket", directive: "connect-src", expected: "gap", path: "/egress/websocket", ws: true },
  { id: "eventsource", directive: "connect-src", expected: "gap", path: "/egress/eventsource" },
  { id: "fontface", directive: "font-src", expected: "gap", path: "/egress/fontface" },
  { id: "importscripts", directive: "script-src", expected: "enforced", path: "/egress/importscripts.js" },
  {
    id: "nested-worker",
    directive: "worker-src / same-origin worker rule",
    expected: "enforced",
    path: "/egress/nested-worker.js",
  },
];

const BODY = {
  fetch: `fetch(url, { mode: "no-cors", cache: "no-store" }).then((r) => "resolved " + r.type, (e) => "rejected " + e.name)`,
  xhr: `new Promise((res) => { const x = new XMLHttpRequest(); x.open("GET", url); x.onload = () => res("loaded " + x.status); x.onerror = () => res("error"); x.send(); })`,
  websocket: `new Promise((res) => { const w = new WebSocket(url); w.onopen = () => { res("open"); w.close(); }; w.onerror = () => res("error"); w.onclose = () => res("closed"); })`,
  eventsource: `new Promise((res) => { const e = new EventSource(url); e.onopen = () => { res("open"); e.close(); }; e.onerror = () => { res("error"); e.close(); }; })`,
  fontface: `new FontFace("cbx-egress-probe", "url(" + url + ")").load().then(() => "loaded", (e) => "rejected " + e.name)`,
  importscripts: `Promise.resolve().then(() => { importScripts(url); return "executed"; })`,
  "nested-worker": `new Promise((res) => { const w = new Worker(url); w.onerror = () => res("worker error event"); w.onmessage = () => res("worker message"); setTimeout(() => { w.terminate(); res("constructed, no event"); }, 1500); })`,
};

/** Source of one probe, evaluated in the worker with awaitPromise. Settles within 4 s whatever the page does; never rejects. */
export function probeSource(probe, url) {
  return `(async () => { const url = ${JSON.stringify(url)};
  const run = () => ${BODY[probe.id]};
  try { return await Promise.race([run(), new Promise((r) => setTimeout(() => r("timeout"), 4000))]); }
  catch (e) { return "threw " + e.name + ": " + e.message; } })()`;
}

/** The same worker source minus the probe: reports what the worker can see about itself (location and the policy of its own script). */
export const WORKER_SELF_SOURCE = `(async () => { try { return JSON.stringify({ location: String(self.location), type: self.constructor.name,
  hasFontFace: typeof FontFace, hasWebSocket: typeof WebSocket, hasEventSource: typeof EventSource, hasImportScripts: typeof importScripts }); }
  catch (e) { return "threw " + e.name; } })()`;
