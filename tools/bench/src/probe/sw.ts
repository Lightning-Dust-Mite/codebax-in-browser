/// <reference path="./chrome-min.d.ts" />
// Probe service worker. Drives offscreen create/analyze/close cycles. Every collector call is awaited, and the collector replies
// only after it has taken the sample tied to the event, so the next step cannot race the sample.
import type { ProbeConfig } from "../probe-config.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let cfgPromise: Promise<ProbeConfig> | undefined;
const config = (): Promise<ProbeConfig> => {
  cfgPromise ??= fetch(chrome.runtime.getURL("config.json"))
    .then((r) => r.json() as Promise<ProbeConfig>) // packaged by the runner; not untrusted input
    .catch((e: unknown) => {
      cfgPromise = undefined; // never cache a failure
      throw e;
    });
  return cfgPromise;
};

/** Reports a probe failure to the collector so the runner stops instead of idling until its timeout. */
async function reportFailure(where: string, e: unknown): Promise<void> {
  try {
    await ev(`name=probe_error&where=${where}&msg=${encodeURIComponent(e instanceof Error ? e.message : String(e))}`);
  } catch {
    /* the collector is unreachable; the runner's timeout is the backstop */
  }
}

async function ev(query: string): Promise<string> {
  const { port } = await config();
  const res = await fetch(`http://127.0.0.1:${port}/ev?${query}`, { method: "POST" });
  if (!res.ok) throw new Error(`collector rejected ${query}: HTTP ${res.status}`);
  return res.text();
}

let keepaliveTimer: ReturnType<typeof setInterval> | undefined;
let doneResolve: ((how: string) => void) | undefined;
let cancelAck: ((workerMs: number) => void) | undefined;

chrome.runtime.onMessage.addListener((m, _sender, reply) => {
  if (m.type === "done") doneResolve?.("done");
  else if (m.type === "cancel_ack") cancelAck?.(Number(m["worker_ms"]));
  else if (m.type === "mid") {
    void (async () => {
      try {
        const { mode } = await config();
        await ev(`name=analysis_mid&i=${String(m["i"])}`); // blocks off.ts until the sample is taken
        if (mode === "close_during") doneResolve?.("closed_during");
        if (mode === "cancel") doneResolve?.("cancel");
      } catch (e) {
        await reportFailure("mid", e);
      } finally {
        reply("ok"); // never leave the offscreen document waiting
      }
    })();
    return true;
  }
  return undefined;
});

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const { cycles, mode } = await config();
    await chrome.storage.session.set({ n: 0, cycles, mode });
    await ev("name=installed"); // returns at once; the runner settles the baseline in the background
    chrome.alarms.create("tick", { delayInMinutes: 1.5 });
  } catch (e) {
    await reportFailure("installed", e);
  }
});

chrome.alarms.onAlarm.addListener(async () => {
  try {
    await runTick();
  } catch (e) {
    await reportFailure("alarm", e);
  }
});

async function runTick(): Promise<void> {
  const { mode } = await config();
  const { n = 0, cycles = 0 } = (await chrome.storage.session.get(["n", "cycles"])) as { n?: number; cycles?: number };
  if (n === 0 && (await ev("name=ready")) !== "yes") {
    chrome.alarms.create("tick", { delayInMinutes: 0.5 }); // keep handlers short: no idling in timers
    return;
  }
  if (n >= cycles) {
    await ev("name=finished");
    return;
  }
  const i = n + 1;
  if ((mode === "keepalive" || mode === "control_keepalive") && keepaliveTimer === undefined)
    keepaliveTimer = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000); // MEASUREMENT ONLY: never in the product
  await chrome.storage.session.set({ n: i });
  await ev(`name=cycle_start&i=${i}`);
  if (mode === "control" || mode === "control_keepalive") {
    await sleep(15_000); // control modes never create an offscreen document
    await ev(`name=closed&i=${i}`);
  } else {
    const done = new Promise<string>((r) => (doneResolve = r));
    await chrome.offscreen.createDocument({
      url: `off.html?i=${i}`,
      reasons: ["WORKERS"],
      justification: "V2 reclamation probe",
    });
    await ev(`name=created&i=${i}`);
    const how = await done;
    if (mode === "cancel") {
      const t = performance.now();
      const ack = new Promise<number>((r) => (cancelAck = r));
      void chrome.runtime.sendMessage({ type: "cancel" }).catch(() => undefined);
      const workerMs = await Promise.race([ack, sleep(5000).then(() => -1)]);
      await ev(`name=cancel_ack&i=${i}&sw_ms=${Math.round(performance.now() - t)}&worker_ms=${workerMs}`);
    } else if (mode === "normal" || mode === "keepalive") {
      await ev(`name=analyzer_done&i=${i}`);
      await sleep(3000);
    }
    const tc = performance.now();
    await chrome.offscreen.closeDocument();
    await ev(`name=closed&i=${i}&how=${how}&close_ms=${Math.round(performance.now() - tc)}`);
  }
  chrome.alarms.create("tick", { delayInMinutes: 1.2 });
}
