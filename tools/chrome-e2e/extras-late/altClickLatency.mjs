// Cold and warm latency of Alt-click Find Usages in real Chrome, measured end to end from the harness: the clock starts before the trusted
// click is dispatched and stops when a NEW panel is mounted AND shows usage ROWS (state usages or partial, at least one row button) (read through the DevTools DOM domain, because
// the panel is in a closed shadow root). Includes the definition lookup, the worker round trip and the render, and the harness's own polling
// (tens of ms). A shared hosted Linux runner is NOT a device or a Mac: these numbers are informational with a deliberately generous
// regression bound, never a performance claim and never evidence for the product's latency budgets.
//   first click = the first Alt-click on a fresh document after the Alt-hover intent delivered lazy.js (delivery itself is not timed); warm = repeated Alt-clicks afterwards (P50 / P95).

import { locate } from "../fixture.mjs";
import { MOD, tokenPointExpression } from "../ghLib.mjs";

export const WARM_CLICKS = 20;
export const WARM_P95_BOUND_MS = 3000;
export const FIRST_CLICK_BOUND_MS = 15_000;

/** Nearest-rank percentile of a list of numbers (p in 0..100); null for an empty list. */
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

export async function run(env) {
  const { cdp, pageSession, sleep, waitFor, now, evalPage, press, domPanel, assertion, step, evidence, pageUrl, line } =
    env;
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
  const col = locate("src/main.ts", line, "add");
  const token = await evalPage(tokenPointExpression(line, col, 3)).catch(() => null);
  if (token === null) {
    step("alt-click-latency", "NOT_VERIFIED", "the token point could not be measured");
    // A measurement that could not be taken must not let the run pass.
    assertion("alt-click-latency-completed", false, { reason: "the token point could not be measured" });
    return;
  }
  // The user's own hover with Alt held is the intent that delivers lazy.js; its delivery is excluded from the click timings below, so
  // "first click" means: first lookup in a fresh document, chunk already present. It is NOT the cold-click budget: caches from earlier phases of this run are warm.
  await cdp.send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", x: 20, y: 20, modifiers: MOD.alt },
    pageSession,
    20_000,
  );
  await sleep(300);
  await cdp.send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", x: token.x, y: token.y, modifiers: MOD.alt },
    pageSession,
    20_000,
  );
  await sleep(3000);
  const once = async () => {
    const before = (await domPanel()).regionId;
    const t0 = now();
    await press(token, MOD.alt);
    for (;;) {
      const d = await domPanel();
      if (d.usages && d.regionId !== before && (d.state === "usages" || d.state === "partial") && d.rowIds.length > 0)
        return now() - t0;
      if (now() - t0 > 20_000) return null;
      await sleep(15);
    }
  };
  const firstClick = await once();
  const warm = [];
  for (let i = 0; i < WARM_CLICKS; i++) {
    await sleep(150);
    const ms = await once();
    if (ms !== null) warm.push(ms);
  }
  const p50 = percentile(warm, 50);
  const p95 = percentile(warm, 95);
  evidence.informational.altClickLatencyMs = {
    NOTE: "hosted shared Linux runner, harness-side clock including CDP polling; not a device, not a Mac, not a budget claim",
    firstClick,
    warmSamples: warm.length,
    warmP50: p50,
    warmP95: p95,
    warmMax: warm.length ? Math.max(...warm) : null,
  };
  assertion("alt-click-latency-completed", firstClick !== null && warm.length === WARM_CLICKS, {
    firstClick,
    warmSamples: warm.length,
  });
  assertion(
    "alt-click-latency-within-generous-regression-bound",
    firstClick !== null && firstClick <= FIRST_CLICK_BOUND_MS && p95 !== null && p95 <= WARM_P95_BOUND_MS,
    { firstClick, p95, bounds: { FIRST_CLICK_BOUND_MS, WARM_P95_BOUND_MS } },
  );
  step(
    "alt-click-latency",
    "PASS",
    `first click on a fresh document ${firstClick} ms, warm P50 ${p50} ms, P95 ${p95} ms over ${warm.length} clicks (hosted runner, informational). NOT_VERIFIED on real hardware: warm definition/references P95 <= 100 ms and cold click <= 100 ms (the first click here is not a cold click)`,
  );
}
