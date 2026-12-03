// Minimal Chrome DevTools Protocol client over the browser's WebSocket endpoint (Node's built-in WebSocket; no dependency).
// Flattened sessions: every command carries a sessionId, every event arrives on the one socket.

export class Cdp {
  #ws;
  #next = 1;
  #pending = new Map();
  onEvent = () => {};

  static async connect(url) {
    const cdp = new Cdp();
    cdp.#ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      cdp.#ws.onopen = () => resolve();
      cdp.#ws.onerror = () => reject(new Error(`cannot open ${url}`));
    });
    cdp.#ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== undefined) {
        const p = cdp.#pending.get(msg.id);
        if (p === undefined) return;
        cdp.#pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result ?? {});
      } else {
        cdp.onEvent(msg);
      }
    };
    cdp.#ws.onclose = () => {
      for (const p of cdp.#pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`${p.method}: connection closed`));
      }
      cdp.#pending.clear();
    };
    return cdp;
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 60_000) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method}: timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer, method });
      this.#ws.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    });
  }

  close() {
    try {
      this.#ws.close();
    } catch {
      // already closed
    }
  }
}
