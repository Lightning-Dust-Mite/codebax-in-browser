const PORT = 47833;
const ev = (name) => fetch(`http://127.0.0.1:${PORT}/ev?name=${name}`, { method: "POST" }).catch(() => {});
chrome.runtime.onInstalled.addListener(async () => {
  await ev("installed");
  await new Promise((r) => setTimeout(r, 3000));
  await chrome.offscreen.createDocument({ url: "off.html", reasons: ["WORKERS"], justification: "MVP0 memory probe" });
  await ev("created");
});
chrome.runtime.onMessage.addListener(async (m) => {
  if (m.type === "done") { await ev("analyzer_done"); await new Promise((r) => setTimeout(r, 4000)); await chrome.offscreen.closeDocument(); await ev("closed"); }
});
