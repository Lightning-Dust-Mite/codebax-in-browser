// Cycle driver. State lives in storage.session because the service worker terminates when idle; an alarm wakes it per cycle.
const PORT = 47834;
const ev = (q) => fetch(`http://127.0.0.1:${PORT}/ev?${q}`, { method: "POST" }).catch(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let doneResolve;
chrome.runtime.onMessage.addListener((m) => { if (m.type === "done" && doneResolve) doneResolve(); });

chrome.runtime.onInstalled.addListener(async () => {
  const { cycles } = await (await fetch(`http://127.0.0.1:${PORT}/config`)).json();
  await chrome.storage.session.set({ n: 0, cycles });
  await ev("name=installed");
  chrome.alarms.create("tick", { delayInMinutes: 0.2, periodInMinutes: 1 });
});

chrome.alarms.onAlarm.addListener(async () => {
  const { n = 0, cycles = 0 } = await chrome.storage.session.get(["n", "cycles"]);
  if (n >= cycles) { await chrome.alarms.clear("tick"); await ev("name=finished"); return; }
  await chrome.storage.session.set({ n: n + 1 });
  await ev(`name=cycle_start&i=${n + 1}`);
  const done = new Promise((r) => (doneResolve = r));
  await chrome.offscreen.createDocument({ url: "off.html", reasons: ["WORKERS"], justification: "V2 reclamation probe" });
  await ev(`name=created&i=${n + 1}`);
  await done;
  await ev(`name=analyzer_done&i=${n + 1}`);
  await sleep(3000);
  await chrome.offscreen.closeDocument();
  await ev(`name=closed&i=${n + 1}`);
});
