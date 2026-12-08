// E1 nested worker: proves a worker may spawn a worker and use IndexedDB.
self.onmessage = (e) => {
  if (e.data.op !== "ping") return;
  const req = indexedDB.open("e1-nested", 1);
  req.onupgradeneeded = () => req.result.createObjectStore("kv");
  req.onsuccess = () => {
    req.result.close();
    self.postMessage({ nested: true, idb: true });
  };
  req.onerror = () => self.postMessage({ nested: true, idb: false, error: String(req.error) });
};
