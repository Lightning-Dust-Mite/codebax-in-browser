// Runs pyright's official browser worker inside the offscreen document, performs queries, then tells the SW it is done.
(async () => {
  const w = new Worker("pyright/worker.js"); let id = 0; const pending = new Map(); let ready; const rp = new Promise((o) => (ready = o));
  w.onmessage = (e) => { const m = e.data; if (m.method === "pyright/ready") ready(); else if (m.method && m.id !== undefined) w.postMessage({ jsonrpc: "2.0", id: m.id, result: m.method === "workspace/configuration" ? m.params.items.map(() => ({})) : null }); else if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } };
  const req = (method, params) => new Promise((ok) => { const i = ++id; pending.set(i, ok); w.postMessage({ jsonrpc: "2.0", id: i, method, params }); });
  await rp; await req("initialize", { processId: null, rootUri: "file:///w", capabilities: { workspace: { configuration: true } } });
  w.postMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  const text = "import os\n\ndef f(x):\n    return os.getpid() + x\n\nf(1)\n";
  w.postMessage({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: "file:///w/a.py", languageId: "python", version: 1, text } } });
  for (let i = 0; i < 50; i++) await req("textDocument/definition", { textDocument: { uri: "file:///w/a.py" }, position: { line: 5, character: 0 } });
  chrome.runtime.sendMessage({ type: "done" });
})();
