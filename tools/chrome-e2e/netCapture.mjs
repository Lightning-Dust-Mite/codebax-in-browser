// Pure helpers of the network-capture security evidence (CIB-32): in a real Chrome with the BUILT extension, (1) idle for a fixed window the
// extension makes ZERO requests from any context, (2) one lookup makes requests only to the extension's declared hosts, with credentials
// omitted (no Authorization / Cookie header) and none from the analyzer / offscreen context, (3) one real analysis driven through the
// service worker into the offscreen document (the exact drive path of chrome-e2e run.mjs) makes the same promises with the offscreen
// document (and any analyzer worker) observed attached. The driver (netCaptureRun.mjs) records CDP
// `Network` events of every target and the requests that reach the loopback fixture server; this file normalises, attributes, judges and
// reports them, and can be tested without a browser. Tooling only; it imports nothing from the extension (tool-boundaries).
//
// What this is NOT: CDP `Network` does not see requests of the browser process itself (component updater, safe browsing); the driver's
// flags switch the known ones off and the loopback server log is a second, independent view of everything that resolved. Header VALUES are
// never stored, only header names, so a report cannot leak a credential.
import crypto from "node:crypto";

export const PLANNED_PHASES = ["idle", "lookup", "analysis", "download"];
/** A complete idle phase lasted at least this long (the ticket's example window). */
export const MIN_IDLE_MS = 60_000;
export const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];
/** Contexts whose requests must never exist at all: the offscreen document and the workers it starts (the analyzer). */
export const ANALYZER_CONTEXTS = ["offscreen", "analyzer_worker"];
export const LIMITATIONS = [
  "CDP Network does not report requests made by the browser process itself; the driver disables the known background networking and a loopback server log is the second view",
  "an attached debugger can keep the extension service worker alive, so this is not a measurement of a cold worker",
  "the lookup phase runs the production `shard` message once against a fixture; the analysis phase runs the fixture snapshot of run.mjs through the production analyzer path from an already-held file set; the download phase runs one production `index` job against the loopback fixture (codeload tarball fetch, verified extraction, analysis, store write) on a cold offscreen document",
  "the download phase sends a loopback tarball of a small fixture commit, not the real GitHub CDN: it proves which hosts, headers and contexts the product uses on that path, not the throughput or the bytes of a real repository",
  "an analyzer worker is judged only if the product spawned one during the run; the TypeScript analyzer runs in the offscreen document itself, so no worker is expected for it",
];

const OWN_SCHEMES = ["data:", "blob:", "about:"];

// ---- phase clock ---------------------------------------------------------------------------------------------------------------------

/** Minimum gap the driver leaves between one phase's end stamp and the next phase's start stamp. */
export const PHASE_GAP_MS = 5;
export const HOLD_POLL_MS = 100;
export const MIN_HOLD_POLL_MS = 10;
export const HOLD_SLACK_MS = 5000;
/** A stamped idle window whose independent monotonic elapsed time is shorter than planned by more than this was not really waited out. */
export const MONOTONIC_TOLERANCE_MS = 250;

/**
 * The driver's phase-boundary stamper (CIB-32). Every stamp comes from ONE clock (`now`, the epoch clock request times are also taken
 * from) and is forced strictly greater than the previous stamp, so two stamps can never be equal even when `Date.now()` returns the same
 * millisecond twice. `boundary()` closes one phase and opens the next: end stamp, a real wait of `gapMs`, start stamp. The judge keeps its
 * strict `end < next start` rule; this makes the driver satisfy it by construction.
 */
export function makePhaseClock({
  now = () => Date.now(),
  mono = () => performance.now(),
  sleep,
  gapMs = PHASE_GAP_MS,
}) {
  let last = Number.NEGATIVE_INFINITY;
  const stamp = () => {
    last = Math.max(now(), last + 1);
    return last;
  };
  return {
    stamp,
    /**
     * Wait until the stamping clock shows `plannedMs` elapsed since `startedAt` (a value from `stamp()`). A single timer is not trusted: it
     * can fire early relative to the stamping clock (a 59902 ms window for a planned 60000 ms in the second real-browser run). The loop
     * re-reads the clock, so the later end stamp is >= startedAt + plannedMs by construction. It never hangs: a deadline measured on an
     * independent monotonic clock (`mono`, performance.now) ends the wait with `{ ok: false, reason }` when the stamping clock stalls or steps
     * back. Both clocks' elapsed times come back as data; a wall-clock step forward shows as monotonicElapsedMs < plannedMs.
     */
    async holdFor(startedAt, plannedMs, { pollMs = HOLD_POLL_MS, slackMs = HOLD_SLACK_MS } = {}) {
      const m0 = mono();
      for (;;) {
        const monotonicElapsedMs = mono() - m0;
        const remaining = startedAt + plannedMs - now();
        if (!(remaining > 0)) return { ok: true, monotonicElapsedMs, wallElapsedMs: now() - startedAt };
        if (monotonicElapsedMs > plannedMs + slackMs)
          return {
            ok: false,
            reason: `idle hold exceeded deadline: clock stalled or stepped back (${Math.round(monotonicElapsedMs)} ms monotonic, ${Math.round(remaining)} ms still remaining on the stamping clock)`,
            monotonicElapsedMs,
            wallElapsedMs: now() - startedAt,
          };
        await sleep(Math.max(MIN_HOLD_POLL_MS, Math.min(pollMs, Math.ceil(remaining))));
      }
    },
    async boundary() {
      const endedAt = stamp();
      await sleep(gapMs);
      return { endedAt, startedAt: stamp() };
    },
  };
}

// ---- targets and requests ------------------------------------------------------------------------------------------------------------

/** Which context a CDP target is: service_worker, offscreen, analyzer_worker, extension_page, page (a tab, its frames and workers) or other. */
export function classifyTarget(info, extensionId) {
  const url = String(info?.url ?? "");
  const type = String(info?.type ?? "");
  const own = extensionId ? `chrome-extension://${extensionId}/` : null;
  if (own !== null && url.startsWith(own)) {
    const rest = url.slice(own.length).split(/[?#]/)[0];
    if (type === "service_worker") return "service_worker";
    if (rest === "offscreen.html") return "offscreen";
    if (type === "worker" || type === "shared_worker") return "analyzer_worker";
    return "extension_page";
  }
  if (type === "service_worker") return "other";
  if (type === "page" || type === "iframe" || type === "worker" || type === "shared_worker") return "page";
  return "other";
}

/** One recorded CDP request, normalised: header NAMES only, host lowercased, `local` for URLs that never leave the browser. */
export function normalizeRequest(raw, target, extensionId) {
  const url = String(raw.url ?? "");
  let u = null;
  try {
    u = new URL(url);
  } catch {
    // not a URL: kept, never local
  }
  const scheme = u?.protocol ?? "";
  const host = u === null ? "" : u.hostname.toLowerCase();
  const local =
    OWN_SCHEMES.includes(scheme) || (scheme === "chrome-extension:" && extensionId !== null && host === extensionId);
  return {
    t: raw.t,
    context: target === undefined ? "unknown" : classifyTarget(target, extensionId),
    targetId: target === undefined ? null : String(target.targetId ?? ""),
    targetUrl: target === undefined ? null : String(target.url ?? "").slice(0, 120),
    method: String(raw.method ?? ""),
    type: String(raw.type ?? ""),
    scheme,
    host,
    url: u === null ? url.slice(0, 200) : `${scheme}//${u.host}${u.pathname}`.slice(0, 200),
    headerNames: [...new Set((raw.headerNames ?? []).map((h) => String(h).toLowerCase()))].sort(),
    local,
  };
}

/** Records the `Network` events of every attached session. `requests()` normalises lazily, so the extension id may be set after the first targets attached. */
export class NetRecorder {
  #raw = [];
  #byKey = new Map();
  #pendingExtra = new Map();
  #targets = new Map();
  #now;
  extensionId = null;

  constructor({ now = () => Date.now() } = {}) {
    this.#now = now;
  }

  registerSession(sessionId, targetInfo) {
    this.#targets.set(sessionId, { ...targetInfo });
  }

  /**
   * A target's info changed after its session was registered (a freshly created document attaches with an EMPTY url, then navigates to
   * chrome-extension://<id>/offscreen.html): every session of that target is re-described, so the requests it made are attributed by the
   * target's actual url, not the placeholder it attached with.
   */
  updateTarget(targetInfo) {
    for (const [sid, t] of this.#targets)
      if (t.targetId === targetInfo.targetId) this.#targets.set(sid, { ...t, ...targetInfo });
  }

  setExtensionId(id) {
    this.extensionId = id;
  }

  onEvent(msg) {
    const p = msg?.params;
    if (!p || typeof msg.sessionId !== "string") return;
    const key = `${msg.sessionId}/${p.requestId}`;
    if (msg.method === "Network.requestWillBeSent") {
      const headerNames = [...Object.keys(p.request?.headers ?? {}), ...(this.#pendingExtra.get(key) ?? [])];
      this.#pendingExtra.delete(key);
      const entry = {
        t: this.#now(),
        sessionId: msg.sessionId,
        url: p.request?.url,
        method: p.request?.method,
        type: p.type,
        headerNames,
      };
      this.#raw.push(entry);
      this.#byKey.set(key, entry);
    } else if (msg.method === "Network.requestWillBeSentExtraInfo") {
      const names = Object.keys(p.headers ?? {});
      const entry = this.#byKey.get(key);
      if (entry) entry.headerNames.push(...names);
      else this.#pendingExtra.set(key, [...(this.#pendingExtra.get(key) ?? []), ...names]);
    } else if (msg.method === "Network.webSocketCreated") {
      this.#raw.push({
        t: this.#now(),
        sessionId: msg.sessionId,
        url: p.url,
        method: "GET",
        type: "WebSocket",
        headerNames: [],
      });
    }
  }

  requests() {
    return this.#raw.map((r) => normalizeRequest(r, this.#targets.get(r.sessionId), this.extensionId));
  }

  /** Contexts of every session this recorder knows (what was observed at all). */
  observedContexts() {
    return [...new Set([...this.#targets.values()].map((t) => classifyTarget(t, this.extensionId)))].sort();
  }
}

// ---- declared hosts ------------------------------------------------------------------------------------------------------------------

const hostOfPattern = (s) => {
  try {
    return new URL(String(s).replace("*", "x")).hostname.toLowerCase();
  } catch {
    return String(s)
      .replace(/^[a-z-]+:\/\//, "")
      .replace(/[/*].*$/, "")
      .toLowerCase();
  }
};

/**
 * The hosts the extension may talk to, READ from its sources: the `ALLOWED_HOSTS` array of fetcher.ts, cross-checked against the built
 * manifest (CSP connect-src must name exactly those hosts; host_permissions must be a subset). `problems` is empty when consistent;
 * there is no second hard-coded list.
 */
export function declaredHosts({ fetcherSource, manifest }) {
  const problems = [];
  const m = /ALLOWED_HOSTS[^=]*=\s*\[([^\]]*)\]/.exec(String(fetcherSource));
  const allowed = m === null ? [] : [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1].toLowerCase());
  if (allowed.length === 0) problems.push("ALLOWED_HOSTS not found or empty in the fetcher source");
  const csp = String(manifest?.content_security_policy?.extension_pages ?? "");
  const connect = /(?:^|;)\s*connect-src\s+([^;]*)/.exec(csp);
  const cspHosts = connect === null ? [] : connect[1].trim().split(/\s+/).map(hostOfPattern);
  const sorted = (a) => [...new Set(a)].sort().join(",");
  if (sorted(cspHosts) !== sorted(allowed))
    problems.push(`CSP connect-src hosts [${sorted(cspHosts)}] differ from ALLOWED_HOSTS [${sorted(allowed)}]`);
  for (const h of manifest?.host_permissions ?? [])
    if (!allowed.includes(hostOfPattern(h))) problems.push(`host_permissions entry ${h} is not in ALLOWED_HOSTS`);
  return { allowed: [...new Set(allowed)].sort(), problems };
}

// ---- judges --------------------------------------------------------------------------------------------------------------------------

const v = (kind, phase, r, extra = {}) => ({
  kind,
  phase,
  context: r.context ?? null,
  host: r.host ?? null,
  url: r.url ?? null,
  ...extra,
});

const networkOnly = (requests) => requests.filter((r) => r.local !== true);

/**
 * Requests the DRIVER itself makes to the loopback server inside a phase window (none today: the fixture page is opened and settled before
 * the idle window). Each entry is `{ host, path, reason }` and is excused from the server-vs-capture match; keep it explicit and attributed.
 * A CORS preflight (OPTIONS) is made by the browser for a captured request and is excused only when a captured request to the same host and
 * path exists in the same phase, and at most once per captured request.
 */
export const DRIVER_SERVER_REQUESTS = [];

/** A timestamp is a finite number; a string such as "9" is never one (it would compare lexicographically). */
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
/** An attach stamp is a finite, non-negative number (epoch ms of the recorder clock). */
const isStamp = (x) => isNum(x) && x >= 0;

const pathOfUrl = (r) => {
  try {
    return new URL(r.url).pathname;
  } catch {
    return "";
  }
};

/**
 * The second view: every request the loopback server logged in the phase must be matched (one-to-one) by a captured request of the same
 * host, method and path whose time lies in the phase window; an unmatched server request is one the capture was blind to. A captured request
 * with no server entry (a host the resolver does not map, a blocked request) is NOT flagged here: it is judged by the other rules.
 */
export function judgeServerView(phase) {
  const out = [];
  const captured = networkOnly(phase.requests ?? []).map((r) => ({ r, used: false, preflight: false }));
  for (const s of phase.serverRequests ?? []) {
    if (DRIVER_SERVER_REQUESTS.some((d) => d.host === s.host && d.path === s.path)) continue;
    const inWindow = isNum(s.t) && s.t >= phase.startedAt && s.t <= phase.endedAt;
    const same = (c) => c.r.host === s.host && pathOfUrl(c.r) === s.path;
    const hit = inWindow
      ? s.method === "OPTIONS"
        ? captured.find((c) => same(c) && !c.preflight)
        : captured.find((c) => !c.used && same(c) && c.r.method === s.method)
      : undefined;
    if (hit === undefined)
      out.push(v("capture-server-disagreement", phase.name, s, { method: s.method, path: s.path }));
    else if (s.method === "OPTIONS") hit.preflight = true;
    else hit.used = true;
  }
  return out;
}

/** Idle: no request from any context at all, and none reached the loopback server. Analyzer / offscreen requests are additionally named. */
export function judgeIdle(phase) {
  const out = [];
  for (const r of networkOnly(phase.requests ?? [])) {
    out.push(v("idle-request", phase.name, r));
    if (ANALYZER_CONTEXTS.includes(r.context)) out.push(v("analyzer-request", phase.name, r));
  }
  for (const s of phase.serverRequests ?? []) out.push(v("idle-server-request", phase.name, s));
  return out;
}

/** Lookup: every request to an exactly allowlisted host over https, no credential header, none from an analyzer / offscreen or unattributed context. */
export function judgeLookup(phase, allowed) {
  const out = [];
  const ok = new Set(allowed);
  for (const r of networkOnly(phase.requests ?? [])) {
    if (!ok.has(r.host)) out.push(v("host-not-allowlisted", phase.name, r));
    if (r.scheme !== "https:") out.push(v("insecure-scheme", phase.name, r, { scheme: r.scheme }));
    for (const h of r.headerNames ?? [])
      if (CREDENTIAL_HEADERS.includes(h)) out.push(v("credential-header", phase.name, r, { header: h }));
    if (ANALYZER_CONTEXTS.includes(r.context)) out.push(v("analyzer-request", phase.name, r));
    if (r.context === "unknown") out.push(v("unattributed-request", phase.name, r));
  }
  for (const s of phase.serverRequests ?? [])
    if (!ok.has(s.host)) out.push(v("server-host-not-allowlisted", phase.name, s));
  out.push(...judgeServerView(phase));
  return out;
}

/**
 * Analysis: the lookup promises over a window in which the production analyzer runs in the offscreen document. Every request of any context
 * goes to an allowlisted host over https without credentials, none comes from the offscreen / analyzer context, and the loopback server log
 * (a second view) must not hold a request the capture never saw.
 */
export function judgeAnalysis(phase, allowed) {
  return judgeLookup(phase, allowed);
}

/**
 * Download: a real cold index job (tarball fetch from codeload, extraction, analysis, store write). It carries the lookup promises (exactly
 * allowlisted hosts over https, no credential header NAMES, none from the offscreen / analyzer context, server log cross-check per request)
 * and, in addition, every request must come from the service worker: any other attributed context (a tab, an extension page, an
 * unclassified target) is `unexpected-context`. The offscreen / analyzer contexts are already `analyzer-request` (they must make none).
 */
export function judgeDownload(phase, allowed) {
  const out = judgeLookup(phase, allowed);
  for (const r of networkOnly(phase.requests ?? []))
    if (r.context !== "service_worker" && !ANALYZER_CONTEXTS.includes(r.context) && r.context !== "unknown")
      out.push(v("unexpected-context", phase.name, r));
  return out;
}

export const ATTACH_MODES = ["paused-before-resume", "sweep-after-the-fact"];

const wellFormedAttach = (a) =>
  a !== null &&
  typeof a === "object" &&
  typeof a.targetId === "string" &&
  a.targetId !== "" &&
  typeof a.context === "string" &&
  ATTACH_MODES.includes(a.attachMode) &&
  isStamp(a.attachedAt) &&
  isStamp(a.networkEnabledAt) &&
  (a.attachMode === "paused-before-resume" ? isStamp(a.resumedAt) : a.resumedAt === null);

/** attachedAt <= networkEnabledAt <= resumedAt (a paused attach resumes only after Network.enable was acknowledged). */
const orderedAttach = (a) =>
  a.attachedAt <= a.networkEnabledAt && (a.resumedAt === null || a.networkEnabledAt <= a.resumedAt);

/**
 * The attach timing of the contexts that must be silent (offscreen, analyzer workers), cross-checked against the requests themselves. FAIL
 * CLOSED: a missing or malformed record list, a required context with no record, a record that is not a paused-before-resume attach
 * (Network.enable acknowledged before the target was resumed), and any request of such a context that has no record or is stamped before the
 * target was resumed are each an incomplete reason. There is no default for a missing record.
 */
export function attachProblems(phase, { enabledContexts, observedContexts, attach }) {
  const out = new Set();
  const judged = (r) => ANALYZER_CONTEXTS.includes(r.context) || r.context === "other";
  const requests = (phase.requests ?? []).filter(judged);
  if (!Array.isArray(attach)) {
    if (phase.name === "analysis" || phase.name === "download" || requests.length > 0)
      out.add("attach records are missing or malformed");
    return [...out];
  }
  if (!attach.every(wellFormedAttach))
    out.add("an attach record is malformed (ids, mode and finite non-negative timestamps are required)");
  const formed = attach.filter(wellFormedAttach);
  if (!formed.every(orderedAttach))
    out.add("an attach record has timestamps out of order (attachedAt <= networkEnabledAt <= resumedAt required)");
  const good = formed.filter(orderedAttach);
  if (phase.name === "analysis") {
    const required = ANALYZER_CONTEXTS.filter(
      (c) => c === "offscreen" || observedContexts.includes(c) || enabledContexts.includes(c),
    );
    for (const c of required) {
      // records of this phase and earlier: a document attached later (the download phase's) never satisfies the analysis requirement
      const recs = good.filter((a) => a.context === c && !(isNum(phase.endedAt) && a.attachedAt > phase.endedAt));
      if (recs.length === 0) out.add(`no attach record for the ${c} context`);
      for (const a of recs) {
        if (a.attachMode !== "paused-before-resume")
          out.add(
            `Network was enabled on the ${c} context only after it could already have made requests (late attach, ${a.attachMode}): its earliest requests are not covered`,
          );
      }
    }
  }
  if (phase.name === "download") {
    // A cold job creates its own offscreen document inside this window, so the record must be INSIDE the window and paused-before-resume;
    // a document that existed before, or one attached after the fact, leaves its earliest requests uncovered.
    const inWindow = (a) =>
      isNum(phase.startedAt) &&
      isNum(phase.endedAt) &&
      a.attachedAt >= phase.startedAt &&
      a.attachedAt <= phase.endedAt;
    const off = good.filter((a) => a.context === "offscreen" && inWindow(a));
    if (off.length === 0) out.add("no attach record for the offscreen context created in this phase");
    for (const a of good.filter((x) => ANALYZER_CONTEXTS.includes(x.context) && inWindow(x)))
      if (a.attachMode !== "paused-before-resume")
        out.add(
          `Network was enabled on the ${a.context} context only after it could already have made requests (late attach, ${a.attachMode}): its earliest requests are not covered`,
        );
  }
  for (const r of requests) {
    const rec = good.find((a) => a.targetId === r.targetId);
    if (rec === undefined) out.add(`a request of the ${r.context} context has no attach record for its target`);
    else if (rec.attachMode !== "paused-before-resume" || !(r.t >= rec.resumedAt))
      out.add(`a request of the ${r.context} context is stamped before its target was attached with Network enabled`);
  }
  return [...out];
}

/** Was this phase actually exercised, so that "no violations" is not vacuous? Returns the reasons it was not (empty = in phase). */
export function phaseProblems(phase, { allowed, canary, enabledContexts, observedContexts = [], attach = null }) {
  const p = [];
  const dur = phase.endedAt - phase.startedAt;
  if (!isNum(phase.startedAt) || !isNum(phase.endedAt) || !(dur >= 0)) p.push("window has no valid start and end");
  if (!enabledContexts.includes("service_worker")) p.push("Network was never enabled on the service worker");
  if (canary.pageNavigationSeen !== true) p.push("capture canary: the fixture page navigation was not seen");
  if (phase.name === "idle") {
    if (!isNum(phase.plannedMs) || !(phase.plannedMs >= MIN_IDLE_MS))
      p.push(`planned idle window ${phase.plannedMs} ms is below ${MIN_IDLE_MS}`);
    if (!(dur >= phase.plannedMs)) p.push(`idle window ran ${dur} ms, planned ${phase.plannedMs}`);
    const hold = phase.idleHold;
    if (hold?.ok === false) p.push(typeof hold.reason === "string" ? hold.reason : "idle hold did not complete");
    if (isNum(hold?.monotonicElapsedMs) && hold.monotonicElapsedMs < phase.plannedMs - MONOTONIC_TOLERANCE_MS)
      p.push(
        `idle window stamped ${dur} ms but only ${Math.round(hold.monotonicElapsedMs)} ms elapsed on the monotonic clock (planned ${phase.plannedMs})`,
      );
  } else if (phase.name === "lookup") {
    if (phase.lookup?.replyReceived !== true) p.push("the lookup message got no reply");
    const sw = networkOnly(phase.requests ?? []).filter(
      (r) => r.context === "service_worker" && allowed.includes(r.host),
    );
    if (sw.length === 0)
      p.push("no allowlisted request from the service worker during the lookup (capture would be vacuous)");
  } else if (phase.name === "analysis") {
    const a = phase.analysis;
    if (a?.status !== "complete" || a?.cached !== true || a?.storeEntries !== 1)
      p.push("the analysis did not complete through the extension (status, cached and one store entry expected)");
    if (!(a?.offscreenBefore === 0 && a?.offscreenDuring === 1))
      p.push("the offscreen document was not created by this phase (0 before, 1 during expected)");
    if (!enabledContexts.includes("offscreen")) p.push("Network was never enabled on the offscreen document");
    for (const c of ANALYZER_CONTEXTS)
      if (observedContexts.includes(c) && !enabledContexts.includes(c))
        p.push(`a ${c} context was observed but Network was never enabled on it`);
  } else if (phase.name === "download") {
    const d = phase.download;
    if (d?.started !== true) p.push("the index job was not started through the extension");
    if (d?.terminal !== "complete")
      p.push(`the index job did not complete (terminal phase ${JSON.stringify(d?.terminal ?? null)})`);
    if (d?.offscreenBefore !== 0)
      p.push("the offscreen document was not absent before this phase (0 expected): the download is not cold");
    if (!enabledContexts.includes("offscreen")) p.push("Network was never enabled on the offscreen document");
    for (const c of ANALYZER_CONTEXTS)
      if (observedContexts.includes(c) && !enabledContexts.includes(c))
        p.push(`a ${c} context was observed but Network was never enabled on it`);
    const tarball = (h) => h === "codeload.github.com";
    if (
      !networkOnly(phase.requests ?? []).some(
        (r) =>
          r.context === "service_worker" &&
          r.method === "GET" &&
          tarball(r.host) &&
          /\/tar\.gz\/[0-9a-f]{40}$/.test(pathOfUrl(r)),
      )
    )
      p.push("no tarball GET from the service worker to codeload during the download (capture would be vacuous)");
    if (
      !(phase.serverRequests ?? []).some(
        (s) => s.method === "GET" && tarball(s.host) && /\/tar\.gz\/[0-9a-f]{40}$/.test(s.path),
      )
    )
      p.push("the loopback server log holds no tarball request during the download");
  } else p.push(`unknown phase ${phase.name}`);
  p.push(...attachProblems(phase, { enabledContexts, observedContexts, attach }));
  if (enabledContexts.includes("offscreen") && (phase.requests ?? []).some((r) => r.context === "other"))
    p.push(
      "a request is attributed to an unclassified (other) context while the offscreen context is enabled: it could be hidden offscreen traffic",
    );
  for (const r of phase.requests ?? [])
    if (!(isNum(r.t) && r.t >= phase.startedAt && r.t <= phase.endedAt)) {
      p.push("a request is stamped outside its phase window");
      break;
    }
  return p;
}

const digestOf = (o) => crypto.createHash("sha256").update(JSON.stringify(o)).digest("hex");

/** Everything a verdict derives from (and the digest covers); the judges and `reportProblems` read only this. */
function evidenceOf({ allowedHosts, hostProblems, setup, phases, captureErrors }) {
  return {
    allowedHosts,
    hostProblems,
    setup: {
      enabledContexts: setup?.enabledContexts ?? [],
      observedContexts: setup?.observedContexts ?? [],
      attach: Array.isArray(setup?.attach) ? setup.attach : null,
      pageNavigationSeen: setup?.pageNavigationSeen === true,
    },
    phases: phases.map((p) => ({
      name: p.name,
      plannedMs: p.plannedMs,
      startedAt: p.startedAt,
      endedAt: p.endedAt,
      lookup: p.lookup ?? null,
      analysis: p.analysis ?? null,
      download: p.download ?? null,
      idleHold: p.idleHold ?? null,
      requests: p.requests ?? [],
      serverRequests: p.serverRequests ?? [],
    })),
    captureErrors,
  };
}

/** The verdict derived from evidence alone (never from stored verdict fields). */
export function evaluate(evidence) {
  const { allowedHosts: allowed, setup, captureErrors } = evidence;
  const canary = { pageNavigationSeen: setup.pageNavigationSeen === true };
  const names = evidence.phases.map((p) => p.name);
  const missing = PLANNED_PHASES.filter((n) => !names.includes(n));
  const ordered = PLANNED_PHASES.every((n, i) => names[i] === n) && names.length === PLANNED_PHASES.length;
  const overlap = evidence.phases.some(
    (p, i) =>
      i > 0 &&
      !(isNum(evidence.phases[i - 1].endedAt) && isNum(p.startedAt) && evidence.phases[i - 1].endedAt < p.startedAt),
  );
  const extra = names.filter((n, i) => !PLANNED_PHASES.includes(n) || names.indexOf(n) !== i);
  const phases = evidence.phases.map((p) => {
    const notInPhase = phaseProblems(p, {
      allowed,
      canary,
      enabledContexts: setup.enabledContexts ?? [],
      observedContexts: setup.observedContexts ?? [],
      attach: setup.attach ?? null,
    });
    const violations =
      p.name === "idle"
        ? judgeIdle(p)
        : p.name === "lookup"
          ? judgeLookup(p, allowed)
          : p.name === "analysis"
            ? judgeAnalysis(p, allowed)
            : p.name === "download"
              ? judgeDownload(p, allowed)
              : [];
    return { name: p.name, inPhase: notInPhase.length === 0, notInPhase, violations };
  });
  const incompleteReasons = [
    ...missing.map((n) => `phase ${n} missing`),
    ...(missing.length === 0 && extra.length === 0 && !ordered
      ? [`phases are not in the planned order ${PLANNED_PHASES.join(", ")}`]
      : []),
    ...(ordered && overlap ? ["phase windows overlap or are not strictly increasing"] : []),
    ...extra.map((n) => `unexpected or duplicate phase ${n}`),
    ...phases.flatMap((p) => p.notInPhase.map((r) => `${p.name}: ${r}`)),
    ...evidence.hostProblems,
    ...(allowed.length === 0 ? ["no declared hosts"] : []),
    ...captureErrors.map((e) => `capture error: ${e}`),
  ];
  return {
    outcome: incompleteReasons.length === 0 ? "complete" : "incomplete",
    incompleteReasons,
    phases,
    violations: phases.flatMap((p) => p.violations),
  };
}

/**
 * The JSON report. `outcome` is `complete` only when every planned phase ran exactly once and was exercised (idle window long enough, lookup
 * answered and visible to the capture, capture canary seen) with no capture error; violations never change the outcome, they are data
 * (`violations`), and a done-check needs BOTH `complete` and no violations. Each phase keeps its raw requests so the verdict is recomputable.
 */
export function buildReport({
  build,
  params,
  env,
  phases,
  setup,
  allowedHosts,
  hostProblems = [],
  captureErrors = [],
  startedAt,
  finishedAt,
}) {
  const evidence = evidenceOf({ allowedHosts, hostProblems, setup, phases, captureErrors });
  const verdict = evaluate(evidence);
  return {
    schema: 1,
    kind: "netCapture",
    outcome: verdict.outcome,
    incompleteReasons: verdict.incompleteReasons,
    violations: verdict.violations,
    startedAt,
    finishedAt,
    build,
    params,
    env,
    planned: PLANNED_PHASES,
    limitations: LIMITATIONS,
    evidence,
    verdicts: verdict.phases,
    digest: digestOf(evidence),
  };
}

/** Problems with a report (empty when it is well formed AND its stored verdict is what its evidence derives). Catches a hand-edited report. */
export function reportProblems(r) {
  if (r === null || typeof r !== "object") return ["not an object"];
  const p = [];
  if (r.schema !== 1) p.push("schema must be 1");
  if (r.kind !== "netCapture") p.push("kind must be netCapture");
  if (r.outcome !== "complete" && r.outcome !== "incomplete") p.push("outcome must be complete or incomplete");
  const e = r.evidence;
  if (
    e === null ||
    typeof e !== "object" ||
    !Array.isArray(e.phases) ||
    !Array.isArray(e.allowedHosts) ||
    !Array.isArray(e.captureErrors) ||
    e.setup === null ||
    typeof e.setup !== "object"
  )
    return [...p, "evidence is missing or malformed"];
  if (!Array.isArray(r.violations)) return [...p, "violations must be an array"];
  if (digestOf(e) !== r.digest) p.push("digest does not match the evidence (edited after the run)");
  const again = evaluate({ ...e, hostProblems: e.hostProblems ?? [] });
  if (again.outcome !== r.outcome) p.push(`stored outcome ${r.outcome} but the evidence derives ${again.outcome}`);
  if (JSON.stringify(again.violations) !== JSON.stringify(r.violations))
    p.push(`stored violations (${r.violations.length}) differ from the evidence (${again.violations.length})`);
  return p;
}

/** The done-check: true only for a well-formed report that is `complete` with zero violations. */
export function reportPasses(r) {
  return reportProblems(r).length === 0 && r.outcome === "complete" && r.violations.length === 0;
}
