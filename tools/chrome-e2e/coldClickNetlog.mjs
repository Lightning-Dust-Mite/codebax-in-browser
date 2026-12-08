// Reads a Chrome `--log-net-log` file and lists the api.github.com requests the extension made (CIB-143 cold-click cost). No debugger is
// attached to the service worker (that would keep it alive), so the net log is the per-request evidence; the anonymous `core.used`
// delta of GET /rate_limit is the quota evidence. Per request: URL, whether a network transaction was sent, whether `If-None-Match` was
// sent, and the status line of the response (304 means the entry was revalidated).

const API = "https://api.github.com/";

/** Header lines of a net-log params.headers (an array of "Name: value" strings, the first may be the request or status line). */
const headerLines = (params) => (Array.isArray(params?.headers) ? params.headers.map(String) : []);

export function apiRequestsFromNetlog(log) {
  const names = new Map(Object.entries(log?.constants?.logEventTypes ?? {}).map(([k, v]) => [v, k]));
  const bySource = new Map();
  const offset = Number(log?.constants?.timeTickOffset ?? 0);
  for (const e of log?.events ?? []) {
    const name = names.get(e.type);
    const id = e.source?.id;
    if (name === undefined || id === undefined) continue;
    let r = bySource.get(id);
    if (name === "URL_REQUEST_START_JOB" && String(e.params?.url ?? "").startsWith(API)) {
      r = {
        url: e.params.url,
        method: e.params.method ?? null,
        sentOnNetwork: false,
        ifNoneMatch: false,
        status: null,
        timeMs: Number(e.time),
        epochMs: Number(e.time) + offset,
      };
      bySource.set(id, r);
      continue;
    }
    if (r === undefined) continue;
    // Chrome names it HTTP_TRANSACTION_SEND_REQUEST_HEADERS (HTTP/1) or HTTP_TRANSACTION_HTTP2_SEND_REQUEST_HEADERS (HTTP/2): only a real network send.
    if (/^HTTP_TRANSACTION_(?:HTTP2_)?SEND_REQUEST_HEADERS$/.test(name)) {
      r.sentOnNetwork = true;
      if (headerLines(e.params).some((h) => /^if-none-match:/i.test(h))) r.ifNoneMatch = true;
    } else if (name === "HTTP_TRANSACTION_READ_RESPONSE_HEADERS") {
      const m = /^HTTP\/[\d.]+ (\d{3})/.exec(headerLines(e.params)[0] ?? "");
      if (m) r.status = Number(m[1]);
    }
  }
  return [...bySource.values()].sort((a, b) => a.timeMs - b.timeMs);
}

/** A request is counted against the quota when it went on the network and was not answered 304 (304 is checked separately, README). */
export function summariseRequests(reqs) {
  const path = (u) => u.slice(API.length).replace(/^repos\/[^/]+\/[^/]+\//, "");
  return {
    total: reqs.length,
    onNetwork: reqs.filter((r) => r.sentOnNetwork).length,
    revalidated304: reqs.filter((r) => r.status === 304).length,
    endpoints: reqs.map((r) => ({
      path: path(r.url),
      network: r.sentOnNetwork,
      ifNoneMatch: r.ifNoneMatch,
      status: r.status,
    })),
  };
}

/** Requests that went on the network inside `[fromMs, toMs]` (epoch ms): the calls one measured lookup spent, by endpoint kind. */
export function networkCallsIn(reqs, fromMs, toMs) {
  const kind = (u) => {
    if (/git\/matching-refs\/heads\//.test(u)) return "heads";
    if (/git\/matching-refs\/tags\//.test(u)) return "tags";
    if (/git\/commits\//.test(u)) return "commit";
    return /^repos\/[^/]+\/[^/]+$/.test(u) ? "repo-id" : "other";
  };
  const inside = reqs.filter((r) => r.epochMs >= fromMs && r.epochMs <= toMs);
  const net = inside.filter((r) => r.sentOnNetwork && !r.url.includes("/_private/"));
  return {
    network: net.length,
    kinds: net.map((r) => kind(r.url.slice(API.length))),
    cacheServed: inside.filter((r) => !r.sentOnNetwork).length,
  };
}
