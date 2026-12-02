// Content script: simulates click -> definition query round trips; reports warm (soon after load) and cold (after idle) latencies.
const q = new URLSearchParams(location.search); const PORT = 47832, idle = +q.get("idle"), file = q.get("file"), pos = +q.get("pos");
const rt = () => { const t = performance.now(); return new Promise((ok) => chrome.runtime.sendMessage({ type: "def", file, pos }, (r) => ok({ roundTripMs: performance.now() - t, swMs: r?.swMs, starts: r?.starts, swAgeMs: r?.swAgeMs, hit: !!r?.def }))); };
(async () => {
  const first = await rt(); const second = await rt(); const third = await rt();
  await new Promise((r) => setTimeout(r, idle));
  const afterIdle = await rt(); const afterIdle2 = await rt();
  await fetch(`http://127.0.0.1:${PORT}/report`, { method: "POST", body: JSON.stringify({ first, second, third, afterIdle, afterIdle2, idle }) });
})();
