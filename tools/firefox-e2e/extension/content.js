// CIB-152 Firefox harness content script (classic; not product code). The Node driver dispatches a "cbx-ff-cmd" CustomEvent whose
// detail is a JSON string {id, msg}; the event page's reply is written to the data-cbx-ff-<id> attribute of <html>. It sends nothing on
// its own: while a job runs the driver sends no command, so no page message can keep the event page alive (ADR-0008 section 13).
function put(id, value) {
  document.documentElement.setAttribute(`data-cbx-ff-${id}`, JSON.stringify(value));
}
document.addEventListener("cbx-ff-cmd", async (ev) => {
  const { id, msg } = JSON.parse(ev.detail);
  try {
    put(id, { reply: await browser.runtime.sendMessage(msg) });
  } catch (e) {
    put(id, { error: String(e) });
  }
});
document.documentElement.setAttribute("data-cbx-ff-ready", "1");
