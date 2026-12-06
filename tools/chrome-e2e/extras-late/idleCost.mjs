// Idle cost of the extension on one github.com-like tab, in real Chrome: after the chunk is loaded and the user has done nothing for a
// window, how much script ran, how much heap is held, and did anything touch the network. `Performance.getMetrics` (ScriptDuration,
// TaskDuration, JSHeapUsedSize) and `Runtime.getHeapUsage` before and after a 5 s idle window. The heap and durations are INFORMATIONAL on a
// shared hosted runner (not a Mac, not a per-tab memory budget); the asserted properties are the ones a runner cannot excuse: no network
// request and no more than a small amount of script during idle (nothing in the extension runs on a timer or observer while idle).

import { lazyNetworkRequests } from "../ghLib.mjs";

export const IDLE_MS = 5000;
export const MAX_IDLE_SCRIPT_MS = 20;

const metricMap = (list) => Object.fromEntries(list.map((m) => [m.name, m.value]));

/** Pure verdict from the two metric snapshots (seconds / bytes, as CDP reports them) and the request count seen while idle. */
export function judgeIdle({ before, after, networkDuringIdle }) {
  const scriptMs = (after.ScriptDuration - before.ScriptDuration) * 1000;
  const taskMs = (after.TaskDuration - before.TaskDuration) * 1000;
  const heapDeltaBytes = after.JSHeapUsedSize - before.JSHeapUsedSize;
  const problems = [];
  // The chunk executed in this tab: the page holds event listeners (the bootstrap's and the chunk's capture listeners). Zero would mean the
  // measurement is of a tab without the extension doing anything, a vacuous pass.
  if (!(after.JSEventListeners > 0)) problems.push("the tab holds no event listeners: the chunk did not execute");
  if (networkDuringIdle !== 0) problems.push(`${networkDuringIdle} network request(s) during idle`);
  if (!(scriptMs <= MAX_IDLE_SCRIPT_MS))
    problems.push(`${scriptMs.toFixed(1)} ms of script during idle (bound ${MAX_IDLE_SCRIPT_MS})`);
  return { ok: problems.length === 0, problems, scriptMs, taskMs, heapDeltaBytes, listeners: after.JSEventListeners };
}

export async function run(env) {
  const { cdp, pageSession, sleep, waitFor, evalPage, assertion, step, evidence, network, pageUrl, line } = env;
  await cdp.send("Page.navigate", { url: pageUrl }, pageSession, 20_000);
  await waitFor(
    "a fresh fixture document",
    async () =>
      (await evalPage(`location.href === ${JSON.stringify(pageUrl)} && document.readyState === "complete"`).catch(
        () => false,
      )) === true
        ? true
        : null,
    30_000,
  );
  await sleep(2000);
  const lazyBefore = lazyNetworkRequests(network).length;
  // Load the chunk the way a user does: a trusted hover with Alt over the code lines.
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 20, y: 20, modifiers: 1 }, pageSession, 20_000);
  await sleep(300);
  const at = await evalPage(
    `(() => { const r = document.querySelector('.react-file-line[data-line-number="${line}"]').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 }; })()`,
  );
  await cdp.send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", x: at.x, y: at.y, modifiers: 1 },
    pageSession,
    20_000,
  );
  await sleep(3000); // chunk delivered, executed and settled
  // Must happen: an idle measurement WITHOUT the chunk loaded would pass vacuously.
  const chunkLoaded = lazyNetworkRequests(network).length - lazyBefore >= 1;
  assertion("idle-cost-chunk-was-loaded", chunkLoaded, {
    lazyRequestsAfterIntent: lazyNetworkRequests(network).length - lazyBefore,
  });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4, modifiers: 0 }, pageSession, 20_000);
  await sleep(500);

  await cdp.send("Performance.enable", {}, pageSession, 20_000);
  const read = async () => metricMap((await cdp.send("Performance.getMetrics", {}, pageSession, 20_000)).metrics);
  const before = await read();
  const heapBefore = await cdp.send("Runtime.getHeapUsage", {}, pageSession, 20_000).catch(() => null);
  const netBefore = network.length;
  await sleep(IDLE_MS);
  const after = await read();
  const heapAfter = await cdp.send("Runtime.getHeapUsage", {}, pageSession, 20_000).catch(() => null);
  const networkDuringIdle = network.length - netBefore;
  await cdp.send("Performance.disable", {}, pageSession, 20_000).catch(() => {});

  const verdict = judgeIdle({ before, after, networkDuringIdle });
  evidence.informational.idleCost = {
    NOTE: "hosted shared Linux runner: informational heap and durations, not a Mac, not a per-tab memory budget; page-process metrics of the tab incl. the content-script isolated world",
    idleMs: IDLE_MS,
    scriptMs: verdict.scriptMs,
    taskMs: verdict.taskMs,
    jsHeapUsedBytesBefore: before.JSHeapUsedSize,
    jsHeapUsedBytesAfter: after.JSHeapUsedSize,
    runtimeHeapUsage: { before: heapBefore, after: heapAfter },
    nodes: after.Nodes,
    listeners: after.JSEventListeners,
    networkDuringIdle,
  };
  assertion("idle-tab-no-network-and-little-script", verdict.ok, verdict);
  step(
    "idle-cost",
    verdict.ok ? "PASS" : "FAIL",
    `${IDLE_MS} ms idle with the chunk loaded: ${verdict.scriptMs.toFixed(1)} ms script, heap ${after.JSHeapUsedSize} B (informational), ${networkDuringIdle} requests. NOT_VERIFIED: the idle <= 30 MiB per tab budget (this is a hosted Linux runner's JS heap, not a per-tab memory measurement and not a Mac)`,
  );
}
