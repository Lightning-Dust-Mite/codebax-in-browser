// Counts SW starts via storage.session; on install, asks the local collector for the idle delay and opens the probe page.
fetch("http://127.0.0.1:47831/swstart", { method: "POST", body: "swstart " + Date.now() }).catch(() => {});const PORT = 47831;
chrome.storage.session.get("starts").then(({ starts = 0 }) => chrome.storage.session.set({ starts: starts + 1, lastStart: Date.now() }));
chrome.runtime.onInstalled.addListener(async () => {
  const { delay } = await (await fetch(`http://127.0.0.1:${PORT}/config`)).json();
  chrome.tabs.create({ url: chrome.runtime.getURL(`page.html?port=${PORT}&delay=${delay}`) });
});
chrome.runtime.onMessage.addListener((m, _s, reply) => { if (m.type === "ping") chrome.storage.session.get(["starts", "lastStart"]).then(reply); return true; });
