// Stateless SW for the V1 probe. Counts its own starts in storage.local so the harness can tell whether a click woke it.
const PORT = 47835;
chrome.storage.local.get("sw_starts").then(({ sw_starts = 0 }) => chrome.storage.local.set({ sw_starts: sw_starts + 1 }));
chrome.runtime.onInstalled.addListener(async () => {
  const cfg = await (await fetch(`http://127.0.0.1:${PORT}/config`)).json();
  const shard = await (await fetch(`http://127.0.0.1:${PORT}/shard.json`)).text();
  await chrome.storage.local.set({ cfg, [cfg.shardKey]: shard, sw_starts: 1 });
  await fetch(`http://127.0.0.1:${PORT}/ev?name=installed&shard_bytes=${shard.length}`, { method: "POST" });
});
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.type !== "def") return;
  chrome.storage.local.get(m.key).then((o) => reply(o[m.key] ?? null));
  return true;
});
