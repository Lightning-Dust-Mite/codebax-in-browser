// Pure derivation of the cold-click phase timeline from harness-side observations (CIB-143, cold lookup memo section 5). Nothing here is shipped:
// the driver (phaseTiming.mjs) records epoch-millisecond marks from outside the product, and this module only subtracts them.
// Every value that cannot be observed from outside is `null`, never an estimate. Kept apart from the driver so node:test covers it without a browser.

/** Which shard-query API call a request path is (the four calls of a SHA route), or `other`. */
export function apiKind(pathname) {
  if (/^\/repos\/[^/]+\/[^/]+$/.test(pathname)) return "repoId";
  if (/^\/repositories\/\d+\/git\/matching-refs\/heads\//.test(pathname)) return "heads";
  if (/^\/repositories\/\d+\/git\/matching-refs\/tags\//.test(pathname)) return "tags";
  if (/^\/repositories\/\d+\/git\/commits\//.test(pathname)) return "commit";
  return "other";
}

const first = (list, pred) => list.find(pred);
const diff = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.round((a - b) * 100) / 100 : null);

/**
 * @param {{
 *   marks: {k: string, t: number, trusted?: boolean}[],         // page-side marks, epoch ms (isolated world)
 *   api: {kind: string, arrive: number, end: number}[],         // fixture server, epoch ms, this sample only
 *   worker: {t: number, status: string}[],                      // ServiceWorker.workerVersionUpdated arrivals at the harness, epoch ms
 * }} o
 */
export function derivePhases({ marks, api, worker }) {
  const at = (k, pred = () => true) => first(marks, (m) => m.k === k && pred(m))?.t ?? null;
  const intent = at("pointerover", (m) => m.trusted === true);
  const boot = at("click-listener-registered");
  const send = at("send");
  const reply = at("reply");
  const press = at("pointerdown", (m) => m.trusted === true);
  const clickEv = at("click", (m) => m.trusted === true);
  const handled = at("click-bubble", (m) => m.trusted === true && m.prevented === true);
  const uiMounted = at("ui-mounted");
  const uiFrames = at("ui-two-frames");
  const calls = [...api].filter((c) => c.kind !== "page" && c.kind !== "other").sort((a, b) => a.arrive - b.arrive);
  let prevEnd = send;
  const perCall = calls.map((c) => {
    const row = { kind: c.kind, gapBeforeMs: diff(c.arrive, prevEnd), callMs: diff(c.end, c.arrive) };
    prevEnd = c.end;
    return row;
  });
  const firstApi = calls[0]?.arrive ?? null;
  const lastEnd = calls.length > 0 ? Math.max(...calls.map((c) => c.end)) : null;
  const starting = first(worker, (w) => w.status === "starting")?.t ?? null;
  const running = first(worker, (w) => w.status === "running" && (starting === null || w.t >= starting))?.t ?? null;
  const repoIdRow = perCall.find((c) => c.kind === "repoId");
  const p = diff(reply, intent);
  const repoIdMs = repoIdRow === undefined ? null : (repoIdRow.gapBeforeMs ?? 0) + (repoIdRow.callMs ?? 0);
  return {
    intentToBootMs: diff(boot, intent),
    bootToSendMs: diff(send, boot),
    sendToFirstApiMs: diff(firstApi, send),
    apiCalls: perCall,
    apiCallCount: calls.length,
    apiSpanMs: diff(lastEnd, firstApi),
    lastApiEndToReplyMs: diff(reply, lastEnd),
    sendToReplyMs: diff(reply, send),
    intentToReplyMs: p,
    workerStartMs: diff(running, starting),
    workerStartObserved: starting !== null && running !== null,
    repoIdWithGapMs: repoIdMs,
    repoIdShareOfIntentToReply:
      repoIdMs === null || p === null || p <= 0 ? null : Math.round((repoIdMs / p) * 1000) / 1000,
    replyToPressMs: diff(press, reply),
    pressToClickEventMs: diff(clickEv, press),
    pressToHandledMs: diff(handled, press),
    pressToUiMountedMs: diff(uiMounted, press),
    pressToUiTwoFramesMs: diff(uiFrames, press),
  };
}

/** Median of the non-null numbers, or null. Nearest-rank, lower middle for even n (the convention of timingStats.mjs `percentile(.., 0.5)`). */
export function medianOf(values) {
  const v = values.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return v.length === 0 ? null : v[Math.max(0, Math.ceil(0.5 * v.length) - 1)];
}
