// E1 worker, spawned by the event page. Spawns a nested worker and uses IndexedDB.
let nested = null;
const waiters = new Map();
function idbCheck() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open("e1-worker", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onerror = () => resolve({ ok: false, error: String(req.error) });
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put("v", "k");
        tx.oncomplete = () => {
          const tx2 = db.transaction("kv", "readonly");
          const g = tx2.objectStore("kv").get("k");
          tx2.oncomplete = () => {
            db.close();
            resolve({ ok: g.result === "v" });
          };
        };
        tx.onerror = () => resolve({ ok: false, error: String(tx.error) });
      };
    } catch (e) {
      resolve({ ok: false, error: String(e) });
    }
  });
}
self.onmessage = async (e) => {
  const m = e.data;
  if (m.op === "init") {
    const out = { id: m.id, workerStarted: true, idb: await idbCheck() };
    try {
      nested = new Worker("/nested.js");
      nested.onerror = (ev) => {
        out.nestedError = String(ev.message ?? ev);
      };
      nested.onmessage = (ev) => {
        const w = waiters.get("nested");
        if (w) {
          waiters.delete("nested");
          w(ev.data);
        }
      };
      out.nested = await new Promise((resolve) => {
        waiters.set("nested", resolve);
        nested.postMessage({ op: "ping" });
        setTimeout(() => resolve({ timeout: true, error: out.nestedError }), 10000);
      });
    } catch (err) {
      out.nested = { constructError: String(err) };
    }
    self.postMessage(out);
  } else if (m.op === "job") {
    const t0 = Date.now();
    const beat = m.heartbeat ? setInterval(() => self.postMessage({ beat: true }), 10000) : null;
    setTimeout(() => {
      if (beat !== null) clearInterval(beat);
      self.postMessage({ id: m.id, done: true, elapsedMs: Date.now() - t0 });
    }, m.ms);
  }
};
