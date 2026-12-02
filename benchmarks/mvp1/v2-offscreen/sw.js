// Cycle driver. State lives in storage.session because the service worker terminates when idle; an alarm wakes it per cycle.
// Every ev() awaits the collector's reply, and the collector replies only AFTER it has taken any sample tied to that event,
// so the next step (e.g. createDocument) cannot race the sample.
const PORT = 47834;
const ev = (q) => fetch(`http://127.0.0.1:${PORT}/ev?${q}`, { method: "POST" }).then((r) => r.text()).catch(() => "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let doneResolve, cancelAck;
let mode = "normal";

chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.type === "done" && doneResolve) doneResolve("done");
  if (m.type === "cancel_ack" && cancelAck) cancelAck(m.worker_ms);
  if (m.type === "mid") {
    // Sample while the analyzer worker is initialized and has answered queries (the real analysis-phase peak).
    ev(`name=analysis_mid&i=${m.i}`).then(async () => {
      if (mode === "close_during") { doneResolve?.("closed_during"); }
      if (mode === "cancel") { doneResolve?.("cancel"); }
      reply("ok");
    });
    return true;
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  const cfg = await (await fetch(`http://127.0.0.1:${PORT}/config`)).json();
  await chrome.storage.session.set({ n: 0, cycles: cfg.cycles, mode: cfg.mode });
  await ev("name=installed"); // collector starts settling the browser-tree baseline in the background
  chrome.alarms.create("tick", { delayInMinutes: 1.5 });
});

chrome.alarms.onAlarm.addListener(async () => {
  const { n = 0, cycles = 0, mode: m = "normal" } = await chrome.storage.session.get(["n", "cycles", "mode"]);
  mode = m;
  // Handlers stay short: an alarm handler that idles in timers for tens of seconds was seen to lose the service worker in headed runs.
  if (n === 0 && (await ev("name=ready")) !== "yes") { chrome.alarms.create("tick", { delayInMinutes: 0.5 }); return; }
  if (n >= cycles) { await ev("name=finished"); return; }
  const i = n + 1;
  await chrome.storage.session.set({ n: i });
  await ev(`name=cycle_start&i=${i}`); // reply after the pre sample
  if (mode === "control") {
    await sleep(15000); // same wall-clock shape as an analysis cycle, no offscreen document
    await ev(`name=closed&i=${i}`);
  } else {
    const done = new Promise((r) => (doneResolve = r));
    await chrome.offscreen.createDocument({ url: `off.html?i=${i}`, reasons: ["WORKERS"], justification: "V2 reclamation probe" });
    await ev(`name=created&i=${i}`); // reply after the loaded sample
    const how = await done;
    if (mode === "cancel") {
      const t = performance.now();
      const ack = new Promise((r) => (cancelAck = r));
      chrome.runtime.sendMessage({ type: "cancel" }).catch(() => {});
      const workerMs = await Promise.race([ack, sleep(5000).then(() => -1)]);
      await ev(`name=cancel_ack&i=${i}&sw_ms=${Math.round(performance.now() - t)}&worker_ms=${workerMs}`);
    } else if (mode === "normal") {
      await ev(`name=analyzer_done&i=${i}`);
    }
    await sleep(mode === "normal" ? 3000 : 0);
    const tc = performance.now();
    await chrome.offscreen.closeDocument();
    await ev(`name=closed&i=${i}&how=${how}&close_ms=${Math.round(performance.now() - tc)}`);
  }
  chrome.alarms.create("tick", { delayInMinutes: 1.2 }); // next cycle after the +45 s post samples complete
});
