// E1 content script (classic). Commands arrive as a JSON string in a "e1-cmd" CustomEvent on document; the result is written to a
// data-e1-<id> attribute on <html>. Uses the bare `chrome.` form on purpose, as lazy/boot.ts does.
function put(id, value) {
  document.documentElement.setAttribute(`data-e1-${id}`, JSON.stringify(value));
}
let heldPort = null;
let pinger = null;
document.addEventListener("e1-cmd", async (ev) => {
  const { id, op, msg } = JSON.parse(ev.detail);
  try {
    if (op === "send") {
      const ret = chrome.runtime.sendMessage(msg);
      const info = { retType: typeof ret, isPromise: ret instanceof Promise, thenable: typeof ret?.then === "function" };
      if (info.thenable) info.reply = await ret;
      put(id, info);
    } else if (op === "send-callback") {
      chrome.runtime.sendMessage(msg, (reply) => put(id, { callbackReply: reply, lastError: chrome.runtime.lastError?.message }));
    } else if (op === "send-browser") {
      const ret = browser.runtime.sendMessage(msg);
      put(id, { isPromise: ret instanceof Promise, reply: await ret });
    } else if (op === "import") {
      const url = chrome.runtime.getURL("/lazy.js");
      const mod = await import(url);
      const ret = mod.sendBare({ op: "boot" });
      put(id, { url, lazyLoaded: mod.lazyLoaded, bareIsPromise: ret instanceof Promise, reply: await ret });
    } else if (op === "port-open") {
      heldPort = chrome.runtime.connect({ name: "e1" });
      heldPort.onMessage.addListener((m) => put(`${id}-msg`, m));
      heldPort.postMessage({ hello: 1 });
      put(id, { opened: true });
    } else if (op === "ping-start") {
      // page-side keep-alive candidates: a runtime.sendMessage ("send") or a port message ("port") every 10 s
      pinger = setInterval(() => (msg.via === "port" ? heldPort.postMessage({ ping: 1 }) : chrome.runtime.sendMessage({ op: "boot" })), 10000);
      put(id, { started: msg.via });
    } else if (op === "ping-stop") {
      clearInterval(pinger);
      put(id, { stopped: true });
    } else if (op === "port-close") {
      heldPort?.disconnect();
      heldPort = null;
      put(id, { closed: true });
    }
  } catch (e) {
    put(id, { error: String(e) });
  }
});
document.documentElement.setAttribute("data-e1-ready", "1");
