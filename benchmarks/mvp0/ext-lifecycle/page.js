// Extension page: fetch CORS, OPFS vs IndexedDB throughput, worker memory-free lifecycle.
const out = { chromium: navigator.userAgent };
globalThis.runProbe = async (url) => {
  try { const r = await fetch(url); out.pageFetch = { ok: r.ok, status: r.status, bytes: (await r.arrayBuffer()).byteLength }; }
  catch (e) { out.pageFetch = { ok: false, error: String(e) }; }
  const N = 4000, SZ = 4096; const payload = new Uint8Array(SZ).map((_, i) => i & 255);
  // OPFS: one file per record in a dir (worst case) and one append file
  const root = await navigator.storage.getDirectory();
  let t = performance.now();
  const dir = await root.getDirectoryHandle("shards", { create: true });
  for (let i = 0; i < 400; i++) { const fh = await dir.getFileHandle("f" + i, { create: true }); const w = await fh.createWritable(); await w.write(payload.slice(0, SZ).buffer.slice(0)); await w.close(); }
  out.opfs_write_400_small_files_ms = performance.now() - t;
  t = performance.now();
  for (let i = 0; i < 400; i++) { const f = await (await dir.getFileHandle("f" + i)).getFile(); await f.arrayBuffer(); }
  out.opfs_read_400_small_files_ms = performance.now() - t;
  // IndexedDB: N records in one tx
  await new Promise((ok, err) => { const d = indexedDB.deleteDatabase("cbx"); d.onsuccess = ok; d.onerror = err; });
  const db = await new Promise((ok, err) => { const r = indexedDB.open("cbx", 1); r.onupgradeneeded = () => r.result.createObjectStore("s"); r.onsuccess = () => ok(r.result); r.onerror = err; });
  t = performance.now();
  await new Promise((ok, err) => { const tx = db.transaction("s", "readwrite"); const st = tx.objectStore("s"); for (let i = 0; i < N; i++) st.put(payload, "k" + i); tx.oncomplete = ok; tx.onerror = err; });
  out.idb_write_4000x4KiB_ms = performance.now() - t;
  const lat = [];
  for (let i = 0; i < 200; i++) { const q = performance.now(); await new Promise((ok, err) => { const r = db.transaction("s").objectStore("s").get("k" + ((i * 37) % N)); r.onsuccess = ok; r.onerror = err; }); lat.push(performance.now() - q); }
  lat.sort((a, b) => a - b); out.idb_point_get_ms = { p50: lat[100], p95: lat[190], max: lat[199] };
  const est = await navigator.storage.estimate(); out.storage_estimate = { quota: est.quota, usage: est.usage };
  out.sharedWorker = typeof SharedWorker; out.crossOriginIsolated = crossOriginIsolated; out.sharedArrayBuffer = typeof SharedArrayBuffer;
  out.hardwareConcurrency = navigator.hardwareConcurrency; out.deviceMemory = navigator.deviceMemory;
  return out;
};
