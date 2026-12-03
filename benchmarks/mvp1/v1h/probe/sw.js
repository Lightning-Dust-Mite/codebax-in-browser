// Stateless SW for the V1 headed probe. The harness serves a copy of this file with PORT rewritten to its --port. On every (re)start it reports "sw_start" to the harness server (fire-and-forget, after the
// listener is registered) so the harness can label a click as having woken the worker from event timestamps, not from a racy counter.
const PORT = 47835;
const report = (q) => fetch(`http://127.0.0.1:${PORT}/ev?${q}`, { method: "POST" }).catch(() => {});
chrome.runtime.onInstalled.addListener(async () => {
  const cfg = await (await fetch(`http://127.0.0.1:${PORT}/config`)).json();
  const shards = await (await fetch(`http://127.0.0.1:${PORT}/shards.json`)).json(); // { key: shardJsonString }
  await chrome.storage.local.set({ cfg, ...shards });
  await report(`name=installed&shards=${Object.keys(shards).length}`);
});
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.type !== "def") return;
  chrome.storage.local.get(m.key).then((o) => reply(o[m.key] ?? null));
  return true;
});
report("name=sw_start");
