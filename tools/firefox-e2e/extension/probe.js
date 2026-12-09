// CIB-152 product-run probe content script (classic; not product code). It is added to a copy of the product extension, so a message sent
// here carries the product's own runtime id. The Node driver dispatches a "cbx-ff-cmd" CustomEvent whose detail is a JSON string {id, msg};
// the reply is written to the data-cbx-ff-<id> attribute of <html>. It sends nothing on its own and never polls.
function put(id, value) {
  document.documentElement.setAttribute(`data-cbx-ff-${id}`, JSON.stringify(value));
}
document.addEventListener("cbx-ff-cmd", async (ev) => {
  const { id, msg } = JSON.parse(ev.detail);
  try {
    put(id, { reply: await browser.runtime.sendMessage(msg), at: Date.now() });
  } catch (e) {
    put(id, { error: String(e), at: Date.now() });
  }
});
document.documentElement.setAttribute("data-cbx-ff-ready", "1");
