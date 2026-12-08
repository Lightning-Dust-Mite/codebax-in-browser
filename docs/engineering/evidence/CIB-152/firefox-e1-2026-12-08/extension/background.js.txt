// E1 event page. Results are returned to the content script; nothing here is product code.
const bootId = Math.random().toString(36).slice(2, 10);
const bootAt = Date.now();
const violations = [];
document.addEventListener("securitypolicyviolation", (e) => {
  violations.push({ directive: e.violatedDirective, blocked: e.blockedURI });
});

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("e1-bg", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function kv(op, key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", op === "get" ? "readonly" : "readwrite");
    const store = tx.objectStore("kv");
    const r = op === "get" ? store.get(key) : store.put(value, key);
    tx.oncomplete = () => {
      db.close();
      resolve(r.result);
    };
    tx.onerror = () => reject(tx.error);
  });
}

const bootReady = (async () => {
  const n = ((await kv("get", "loads")) ?? 0) + 1;
  await kv("put", "loads", n);
  return n;
})();

function spawnWorker() {
  const out = { constructed: false };
  try {
    const w = new Worker("/worker.js");
    out.constructed = true;
    return { w, out };
  } catch (e) {
    out.error = String(e);
    return { w: null, out };
  }
}

let worker = null;
let beats = 0;
let heartbeatApi = false;
const pending = new Map();
function ensureWorker() {
  if (worker) return Promise.resolve(worker.info);
  const { w, out } = spawnWorker();
  if (!w) return Promise.resolve(out);
  const info = { ...out };
  worker = { w, info };
  w.onerror = (e) => {
    info.workerError = String(e.message ?? e);
  };
  w.onmessage = (e) => {
    const m = e.data;
    if (m.beat) {
      beats += 1;
      if (heartbeatApi) browser.runtime.getPlatformInfo();
      return;
    }
    const waiter = pending.get(m.id);
    if (waiter) {
      pending.delete(m.id);
      waiter(m);
    }
  };
  return Promise.resolve(info);
}
function ask(msg, timeoutMs) {
  const id = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    pending.set(id, resolve);
    worker.w.postMessage({ ...msg, id });
    setTimeout(() => {
      if (pending.delete(id)) resolve({ timeout: true });
    }, timeoutMs);
  });
}

function senderInfo(sender) {
  return {
    id: sender.id,
    frameId: sender.frameId,
    hasTab: sender.tab !== undefined,
    tabId: sender.tab?.id,
    url: sender.url,
    origin: sender.origin,
    documentId: sender.documentId,
    keys: Object.keys(sender).sort(),
  };
}

browser.runtime.onMessage.addListener((msg, sender) => {
  const respond = async () => {
    const loads = await bootReady;
    const base = { bootId, bootAt, loads };
    switch (msg.op) {
      case "boot":
        return base;
      case "sender":
        return { ...base, runtimeId: browser.runtime.id, sender: senderInfo(sender) };
      case "worker-checks": {
        const info = await ensureWorker();
        if (!worker) return { ...base, info, violations };
        const r = await ask({ op: "init" }, 15000);
        const bgIdb = await kv("get", "loads");
        return { ...base, info, init: r, bgIdbLoads: bgIdb, violations };
      }
      case "job-await": {
        await ensureWorker();
        const r = await ask({ op: "job", ms: msg.ms }, msg.ms + 20000);
        return { ...base, job: r, doneAt: Date.now() };
      }
      case "job-fire": {
        await ensureWorker();
        const jobKey = `job:${msg.jobId}`;
        await kv("put", jobKey, { startedBoot: bootId, state: "running" });
        // msg.keepalive (E1 follow-up): "api-timer" = bg timer calls an extension API every 10 s; "heartbeat" = worker posts a message
        // to the event page every 10 s; "heartbeat-api" = same, and the event page calls an extension API on each one.
        beats = 0;
        let timer = null;
        if (msg.keepalive === "api-timer") timer = setInterval(() => browser.runtime.getPlatformInfo(), 10000);
        heartbeatApi = msg.keepalive === "heartbeat-api";
        ask({ op: "job", ms: msg.ms, heartbeat: msg.keepalive?.startsWith("heartbeat") === true }, msg.ms + 20000).then((r) => {
          if (timer !== null) clearInterval(timer);
          return kv("put", jobKey, { startedBoot: bootId, state: "done", result: r, doneBoot: bootId, doneAt: Date.now(), beats });
        });
        return { ...base, started: true };
      }
      case "job-status":
        return { ...base, record: (await kv("get", `job:${msg.jobId}`)) ?? null };
      default:
        return { ...base, error: "unknown op" };
    }
  };
  return respond();
});

browser.runtime.onConnect.addListener((port) => {
  port.onMessage.addListener((m) => port.postMessage({ echo: m, bootId }));
});
