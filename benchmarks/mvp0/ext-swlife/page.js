// No debugger attached: ping SW at t=1s, again at t=+delay idle, then report to local collector.
const q = new URLSearchParams(location.search); const port = q.get("port"); const delay = +q.get("delay");
const ping = () => new Promise((ok) => chrome.runtime.sendMessage({ type: "ping" }, ok));
(async () => {
  const a = await ping();
  await new Promise((r) => setTimeout(r, delay));
  const b = await ping();
  await fetch(`http://127.0.0.1:${port}/report`, { method: "POST", body: JSON.stringify({ first: a, second: b, delay }) });
})();
