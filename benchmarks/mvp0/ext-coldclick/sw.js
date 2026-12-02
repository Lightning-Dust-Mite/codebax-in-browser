const PORT = 47832;
const log = (o) => fetch(`http://127.0.0.1:${PORT}/log`, { method: "POST", body: JSON.stringify(o) }).catch(() => {});
let startedAt = Date.now();
chrome.storage.session.get("starts").then(({ starts = 0 }) => chrome.storage.session.set({ starts: starts + 1 }));
const idb = () => new Promise((ok, err) => { const r = indexedDB.open("cbx-idx", 1); r.onupgradeneeded = () => r.result.createObjectStore("s"); r.onsuccess = () => ok(r.result); r.onerror = err; });
chrome.runtime.onInstalled.addListener(async () => {
  const shards = await (await fetch(`http://127.0.0.1:${PORT}/shards.json`)).json();
  const db = await idb();
  await new Promise((ok, err) => { const tx = db.transaction("s", "readwrite"); const st = tx.objectStore("s"); for (const [f, r] of Object.entries(shards)) st.put(Int32Array.from(r), f); tx.oncomplete = ok; tx.onerror = err; });
  await log({ installed: true, files: Object.keys(shards).length });
  const cfg = await (await fetch(`http://127.0.0.1:${PORT}/config`)).json();
  chrome.tabs.create({ url: `http://127.0.0.1:${PORT}/page?idle=${cfg.idle}&file=${encodeURIComponent(cfg.file)}&pos=${cfg.pos}` });
});
const find = (a, pos) => { let lo = 0, hi = a.length / 4 - 1; while (lo <= hi) { const m = (lo + hi) >> 1; const s = a[m * 4], e = a[m * 4 + 1]; if (pos < s) hi = m - 1; else if (pos >= e) lo = m + 1; else return [a[m * 4 + 2], a[m * 4 + 3]]; } return null; };
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.type !== "def") return;
  (async () => { const t = performance.now(); const db = await idb(); const a = await new Promise((ok, err) => { const r = db.transaction("s").objectStore("s").get(m.file); r.onsuccess = () => ok(r.result); r.onerror = err; }); const { starts } = await chrome.storage.session.get('starts'); reply({ def: a ? find(a, m.pos) : null, swMs: performance.now() - t, starts, swAgeMs: Date.now() - startedAt }); })();
  return true;
});
