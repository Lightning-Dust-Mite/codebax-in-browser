const started = Date.now();
self.cbx = { started };
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.type === "ping") { reply({ started, now: Date.now() }); }
  if (m.type === "fetch") {
    (async () => {
      const t = performance.now();
      try {
        const r = await fetch(m.url, { redirect: "follow", credentials: "omit" });
        const b = await r.arrayBuffer();
        reply({ ok: r.ok, status: r.status, bytes: b.byteLength, ms: performance.now() - t, ctx: "service-worker" });
      } catch (e) { reply({ ok: false, error: String(e), ctx: "service-worker" }); }
    })();
    return true;
  }
});
