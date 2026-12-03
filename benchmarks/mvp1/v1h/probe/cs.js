// V1 headed content script. cfg.variant: "A" lookup via service worker message, "B" direct chrome.storage.local read, "C" shard in content-script memory.
// Trigger: Cmd/Ctrl + pointerdown on an identifier. The lookup key is repo+SHA+path from the CURRENT URL (re-read on every click, so soft navigation works);
// the shard payload carries its own identity and a mismatch is REFUSED, never answered. Results go to documentElement.dataset for the harness.
// Variant C preloads the shard of the current route outside any timed region (on ready and on every route change), as a route-watching product would.
(async () => {
  const root = document.documentElement;
  const { cfg } = await chrome.storage.local.get("cfg");
  if (!cfg) { root.dataset.cbxState = "no-cfg"; return; }
  const variant = cfg.variant;
  const parseLoc = () => {
    const m = location.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/([0-9a-f]{40})\/(.+)$/);
    return m ? { repo: `${m[1]}/${m[2]}`, sha: m[3], path: decodeURIComponent(m[4]), key: `shard:${m[1]}/${m[2]}@${m[3]}:${decodeURIComponent(m[4])}` } : null;
  };
  const mem = new Map(); // variant C only
  let lineCount = 0, clicksSinceNav = 0, navCount = 0, watching = location.pathname;
  const refreshLines = () => { lineCount = document.querySelectorAll('[id^="LC"]').length; };
  const preload = async (cur) => {
    if (variant === "C" && cur && !mem.has(cur.key)) { const s = (await chrome.storage.local.get(cur.key))[cur.key]; mem.set(cur.key, s ? JSON.parse(s) : null); }
  };
  const markReady = async () => {
    const cur = parseLoc(); await preload(cur); refreshLines();
    root.dataset.cbxKey = cur ? cur.key : ""; root.dataset.cbxNav = String(navCount); root.dataset.cbxState = `ready-${variant}`;
  };
  root.addEventListener("cbx-refresh", refreshLines); // harness fires this (outside timing) after scrolling, as GitHub renders rows lazily
  setInterval(async () => { // route watcher: soft navigation changes the path without reloading this content script
    if (location.pathname === watching) return;
    watching = location.pathname; navCount++; clicksSinceNav = 0; root.dataset.cbxState = "navigating"; await markReady();
  }, 150);
  await markReady();
  // GitHub overlays a transparent textarea and the code text ignores pointer events, so rows (LC<n> ids, in line order) are binary-searched by box.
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
  const r1 = (v) => Math.round(v * 10) / 10;
  addEventListener("pointerdown", async (e) => {
    if (root.dataset.cbxState !== `ready-${variant}` || !(e.metaKey || e.ctrlKey)) return;
    const t0 = e.timeStamp, tHandler = performance.now();
    const first = clicksSinceNav === 0; clicksSinceNav++;
    const cur = parseLoc(); const word = cur ? wordAt(e.clientX, e.clientY) : null;
    const tIntent = performance.now();
    const base = { variant, key: cur?.key ?? null, first_click_after_navigation_cs: first, nav_count: navCount, visibility: document.visibilityState, focused: document.hasFocus(), dpr: devicePixelRatio, input_delay_ms: r1(tHandler - t0) };
    if (!cur) { root.dataset.cbxResult = JSON.stringify({ ...base, outcome: "REFUSED", refused: "no-sha-in-url", intent_ms: r1(tIntent - t0) }); return; } // branch-name or non-blob URL: never resolved to a SHA, so never answered
    if (!word) { root.dataset.cbxResult = JSON.stringify({ ...base, outcome: "MISS", miss: "no-word", intent_ms: r1(tIntent - t0) }); return; }
    const tLookupStart = performance.now();
    let payload = null;
    if (variant === "C") payload = mem.get(cur.key) ?? null;
    else if (variant === "B") { const s = (await chrome.storage.local.get(cur.key))[cur.key]; payload = s ? JSON.parse(s) : null; }
    else { const s = await chrome.runtime.sendMessage({ type: "def", key: cur.key }); payload = s ? JSON.parse(s) : null; }
    let refused = null, hit = null;
    if (!payload) refused = "no-shard-for-key";
    else if (payload.sha !== cur.sha || payload.repo !== cur.repo || payload.path !== cur.path) refused = "shard-identity-mismatch";
    else hit = payload.defs[word] ?? null;
    const tLookupEnd = performance.now();
    if (hit) {
      const row = document.getElementById(`LC${hit}`) ?? document.querySelector(`[data-line-number="${hit}"]`);
      if (row) { row.scrollIntoView({ block: "center" }); row.style.outline = "2px solid #f0883e"; }
    }
    const tScrollEnd = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const tResult = performance.now();
      root.dataset.cbxResult = JSON.stringify({
        ...base, word, hit, refused, outcome: refused ? "REFUSED" : hit ? "ANSWERED" : "MISS",
        intent_ms: r1(tIntent - t0), lookup_start_ms: r1(tLookupStart - t0), lookup_ms: r1(tLookupEnd - tLookupStart), scroll_ms: r1(tScrollEnd - tLookupEnd), pointerdown_to_paint_ms: r1(tResult - t0),
      });
    }));
  }, true);
})();
