// Runs pyright's official browser worker inside the offscreen document, performs queries, reports progress to the SW.
(async () => {
  const i = +new URLSearchParams(location.search).get("i"); // offscreen documents cannot use chrome.storage
  const w = new Worker("pyright/worker.js"); let id = 0; const pending = new Map(); let ready; const rp = new Promise((o) => (ready = o));
  chrome.runtime.onMessage.addListener((m) => {
    if (m.type === "cancel") { const t = performance.now(); w.terminate(); chrome.runtime.sendMessage({ type: "cancel_ack", worker_ms: Math.round(performance.now() - t) }); }
  });
  w.onmessage = (e) => { const m = e.data; if (m.method === "pyright/ready") ready(); else if (m.method && m.id !== undefined) w.postMessage({ jsonrpc: "2.0", id: m.id, result: m.method === "workspace/configuration" ? m.params.items.map(() => ({})) : null }); else if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } };
  const req = (method, params) => new Promise((ok) => { const k = ++id; pending.set(k, ok); w.postMessage({ jsonrpc: "2.0", id: k, method, params }); });
  await rp; await req("initialize", { processId: null, rootUri: "file:///w", capabilities: { workspace: { configuration: true } } });
  w.postMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  const text = "import os\n\ndef f(x):\n    return os.getpid() + x\n\nf(1)\n";
  w.postMessage({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: "file:///w/a.py", languageId: "python", version: 1, text } } });
  for (let q = 0; q < 50; q++) {
    await req("textDocument/definition", { textDocument: { uri: "file:///w/a.py" }, position: { line: 5, character: 0 } });
    if (q === 24) await chrome.runtime.sendMessage({ type: "mid", i }); // blocks until the collector has sampled
  }
  chrome.runtime.sendMessage({ type: "done" });
})();
