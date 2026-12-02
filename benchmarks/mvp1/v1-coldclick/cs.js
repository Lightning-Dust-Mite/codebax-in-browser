// V1 content script. Variants (cfg.variant): "A" lookup via service worker message, "B" direct chrome.storage.local read,
// "C" shard preloaded into content-script memory. Trigger: Cmd/Ctrl + pointerdown on an identifier. Result is written to
// documentElement.dataset for the harness. The shard key includes the commit SHA taken from the URL (stale/other SHA -> no lookup).
(async () => {
  const m = location.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/([0-9a-f]{40})\/(.+)$/);
  const { cfg } = await chrome.storage.local.get("cfg");
  const root = document.documentElement;
  if (!cfg) { root.dataset.cbxState = "no-cfg"; return; }
  const key = m ? `shard:${m[1]}/${m[2]}@${m[3]}:${m[4]}` : null; // key holds repo+SHA+path: other commit or path -> no hit
  let shard = null, ready = false;
  const parse = (s) => (s ? new Map(Object.entries(JSON.parse(s))) : null);
  if (cfg.variant === "C" && key) { shard = parse((await chrome.storage.local.get(key))[key]); }
  let starts0 = (await chrome.storage.local.get("sw_starts")).sw_starts;
  ready = true; root.dataset.cbxState = `ready-${cfg.variant}`;
  // GitHub overlays a transparent textarea and the code text ignores pointer events, so elementsFromPoint never returns a code row.
  // Rows are LC<n> elements in line order: binary-search them by bounding box (line count read once, outside any timed region).
  const lineCount = document.querySelectorAll('[id^="LC"]').length;
  const rowAt = (y) => {
    let lo = 1, hi = lineCount;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1; const el = document.getElementById(`LC${mid}`);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      if (y < b.top) hi = mid - 1; else if (y > b.bottom) lo = mid + 1; else return el;
    }
    return null;
  };
  const wordAt = (x, y) => {
    const row = rowAt(y);
    if (!row) return null;
    const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) {
      for (const m of n.textContent.matchAll(/[\w$]+/g)) {
        const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
        const b = r.getBoundingClientRect(); if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return m[0];
      }
    }
    return null;
  };
  addEventListener("pointerdown", async (e) => {
    if (!ready || !(e.metaKey || e.ctrlKey) || !key) return;
    const t0 = e.timeStamp; const word = wordAt(e.clientX, e.clientY); if (!word) { root.dataset.cbxResult = JSON.stringify({ miss: "no-word", x: e.clientX, y: e.clientY, lineCount }); return; }
    let hit = null;
    if (cfg.variant === "C") hit = shard?.get(word) ?? null;
    else if (cfg.variant === "B") { const s = (await chrome.storage.local.get(key))[key]; hit = s ? (JSON.parse(s)[word] ?? null) : null; }
    else { const s = await chrome.runtime.sendMessage({ type: "def", key }); hit = s ? (JSON.parse(s)[word] ?? null) : null; }
    if (hit) {
      const row = document.getElementById(`LC${hit}`) ?? document.querySelector(`[data-line-number="${hit}"]`);
      if (row) { row.scrollIntoView({ block: "center" }); row.style.outline = "2px solid #f0883e"; }
    }
    requestAnimationFrame(() => requestAnimationFrame(async () => {
      const ms = Math.round((performance.now() - t0) * 10) / 10;
      const starts1 = (await chrome.storage.local.get("sw_starts")).sw_starts; // outside the timed region; reading storage does not wake the SW
      root.dataset.cbxResult = JSON.stringify({ word, hit, ms, variant: cfg.variant, sw_woke: starts1 !== starts0 });
      starts0 = starts1;
    }));
  }, true);
})();
