/// <reference path="./chrome-min.d.ts" />
// Offscreen document: hosts pyright's official browser worker, answers 50 definition queries, reports progress to the service worker.
// (Offscreen documents cannot use chrome.storage; the cycle number arrives in the URL.)
const cycle = Number(new URLSearchParams(location.search).get("i"));

interface RpcMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: { readonly items?: readonly unknown[] };
  readonly result?: unknown;
}

const worker = new Worker("pyright/worker.js");
let nextId = 0;
const pending = new Map<number, (result: unknown) => void>();
let ready: () => void = () => undefined;
const readyPromise = new Promise<void>((r) => (ready = r));

worker.onmessage = (e: MessageEvent<RpcMessage>) => {
  const m = e.data;
  if (m.method === "pyright/ready") ready();
  else if (m.method !== undefined && m.id !== undefined) {
    const result = m.method === "workspace/configuration" ? (m.params?.items ?? []).map(() => ({})) : null;
    worker.postMessage({ jsonrpc: "2.0", id: m.id, result });
  } else if (m.id !== undefined) {
    pending.get(m.id)?.(m.result);
    pending.delete(m.id);
  }
};

chrome.runtime.onMessage.addListener((m) => {
  if (m.type === "cancel") {
    const t = performance.now();
    worker.terminate();
    void chrome.runtime.sendMessage({ type: "cancel_ack", worker_ms: Math.round(performance.now() - t) });
  }
  return undefined;
});

const request = (method: string, params: unknown): Promise<unknown> =>
  new Promise((ok) => {
    const id = ++nextId;
    pending.set(id, ok);
    worker.postMessage({ jsonrpc: "2.0", id, method, params });
  });

await readyPromise;
await request("initialize", {
  processId: null,
  rootUri: "file:///w",
  capabilities: { workspace: { configuration: true } },
});
worker.postMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
const text = "import os\n\ndef f(x):\n    return os.getpid() + x\n\nf(1)\n";
worker.postMessage({
  jsonrpc: "2.0",
  method: "textDocument/didOpen",
  params: { textDocument: { uri: "file:///w/a.py", languageId: "python", version: 1, text } },
});
for (let q = 0; q < 50; q++) {
  await request("textDocument/definition", {
    textDocument: { uri: "file:///w/a.py" },
    position: { line: 5, character: 0 },
  });
  if (q === 24) await chrome.runtime.sendMessage({ type: "mid", i: cycle }); // blocks until the collector has sampled
}
void chrome.runtime.sendMessage({ type: "done" });

export {}; // makes this file a module so top-level await is allowed
