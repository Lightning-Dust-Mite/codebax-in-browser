// CIB-152 Firefox harness event page (classic `background.scripts`; not product code, never shipped). It drives the REAL built
// analyzerWorker.js (copied from .output/firefox-mv3 by harnessExtension.mjs) over the real analyzer protocol, and reproduces the
// product's keep-alive policy of src/analyzer/workerLifecycle.ts: while the job holds the Worker, runtime.getPlatformInfo() once at
// the start and then every KEEP_ALIVE_MS; nothing while idle. The product's own background.js is NOT exercised here. Job records are
// kept in IndexedDB, so a record still "running" after the job window with a different bootId means the event page was unloaded.

const KEEP_ALIVE_MS = 10_000;
const ANALYSIS_TIMEOUT_MS = 60_000;
const GAP_MS = 1_000;
const bootId = crypto.randomUUID();
const bootAt = Date.now();
const violations = [];
document.addEventListener("securitypolicyviolation", (e) => {
  violations.push({ directive: e.violatedDirective, blocked: e.blockedURI });
});

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("cbx-ff-harness", 1);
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

const enc = new TextEncoder();
const TS_FILES = [
  ["tsconfig.json", '{"compilerOptions":{"strict":true,"target":"ES2022","module":"ESNext"}}'],
  ["src/a.ts", "export function add(a: number, b: number): number {\n  return a + b;\n}\n"],
  ["src/b.ts", 'import { add } from "./a";\nexport const three = add(1, 2);\n'],
];
const PY_FILES = [["pkg/mod.py", "def add(a: int, b: int) -> int:\n    return a + b\n\nthree = add(1, 2)\n"]];

/** One analyze request on the real protocol (src/analyzer/protocol.ts): envelope, a well-formed key, the files as bytes. */
function analyzeRequest(id, language, files) {
  return {
    channel: "codebax-analyzer",
    v: 1,
    type: "analyze",
    id,
    key: {
      host: "github.com",
      repoId: 1,
      sha: "0123456789abcdef0123456789abcdef01234567",
      configFingerprint: "cib152-firefox-harness",
      analyzer: { id: language === "python" ? "py" : "ts", version: "harness" },
      schemaVersion: 2,
    },
    language,
    files: { kind: "bytes", entries: files.map(([path, text]) => ({ path, bytes: enc.encode(text) })) },
    inputComplete: true,
  };
}

function spawn() {
  const w = new Worker("/analyzerWorker.js");
  const state = { w, errors: [], waiters: new Map(), seq: 0 };
  w.addEventListener("error", (e) => state.errors.push(String(e.message ?? e)));
  w.addEventListener("messageerror", () => state.errors.push("messageerror"));
  w.addEventListener("message", (e) => {
    const m = e.data;
    if (m?.channel !== "codebax-analyzer") return;
    if (m.type !== "result" && m.type !== "error" && m.type !== "cancel-ack") return;
    const waiter = state.waiters.get(m.id);
    if (waiter) {
      state.waiters.delete(m.id);
      waiter(m);
    }
  });
  return state;
}

/** Send one request and wait for its terminal reply; returns a small summary (never the shard bytes). */
function analyzeOnce(state, language, files) {
  const id = `${language}-${bootId.slice(0, 8)}-${++state.seq}`.padEnd(8, "0");
  const t0 = Date.now();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      state.waiters.delete(id);
      resolve({ type: "timeout", ms: Date.now() - t0 });
    }, ANALYSIS_TIMEOUT_MS);
    state.waiters.set(id, (m) => {
      clearTimeout(timer);
      const v = m.verdict;
      resolve({
        type: m.type,
        code: m.code,
        status: v?.status,
        reason: v?.reason,
        reasons: v?.reasons,
        shards: Array.isArray(v?.shards) ? v.shards.length : undefined,
        coverage: v?.coverage,
        ms: Date.now() - t0,
      });
    });
    try {
      state.w.postMessage(analyzeRequest(id, language, files));
    } catch (e) {
      clearTimeout(timer);
      state.waiters.delete(id);
      resolve({ type: "post-failed", error: String(e) });
    }
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pings = 0;
const ping = () => {
  pings++;
  browser.runtime.getPlatformInfo().catch(() => undefined);
};

async function probe() {
  const state = spawn();
  const ts = await analyzeOnce(state, "typescript", TS_FILES);
  const tsWarm = await analyzeOnce(state, "typescript", TS_FILES);
  const python = await analyzeOnce(state, "python", PY_FILES);
  state.w.terminate();
  return { ts, tsWarm, python, workerErrors: state.errors, violations: [...violations] };
}

async function runJob(jobId, ms, keepAlive) {
  const key = `job:${jobId}`;
  await kv("put", key, { state: "running", startedBoot: bootId, keepAlive, ms });
  const state = spawn();
  let timer = null;
  pings = 0;
  if (keepAlive) {
    ping();
    timer = setInterval(ping, KEEP_ALIVE_MS);
  }
  const t0 = Date.now();
  const counts = {};
  let analyses = 0;
  while (Date.now() - t0 < ms) {
    const r = await analyzeOnce(state, "typescript", TS_FILES);
    analyses++;
    const k = `${r.type}:${r.status ?? r.code ?? ""}`;
    counts[k] = (counts[k] ?? 0) + 1;
    await sleep(GAP_MS);
  }
  if (timer !== null) clearInterval(timer);
  state.w.terminate();
  await kv("put", key, {
    state: "done",
    startedBoot: bootId,
    doneBoot: bootId,
    keepAlive,
    ms,
    elapsedMs: Date.now() - t0,
    analyses,
    counts,
    pings,
    workerErrors: state.errors,
  });
}

browser.runtime.onMessage.addListener((msg) => {
  const respond = async () => {
    const base = { bootId, bootAt, now: Date.now() };
    switch (msg?.op) {
      case "boot":
        return base;
      case "probe":
        return { ...base, probe: await probe() };
      case "job-start":
        void runJob(msg.jobId, msg.ms, msg.keepAlive === true);
        return { ...base, started: true };
      case "job-status":
        return { ...base, record: (await kv("get", `job:${msg.jobId}`)) ?? null, violations: [...violations] };
      default:
        return { ...base, error: "unknown op" };
    }
  };
  return respond();
});
