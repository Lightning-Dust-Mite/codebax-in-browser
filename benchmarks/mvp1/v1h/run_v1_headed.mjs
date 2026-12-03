// V1 headed harness (CIB-19 follow-up). Modifier-click -> painted result on REAL github.com blob pages, many files and symbols,
// soft navigation, stale-SHA negative controls, first-click decomposition. Raw CDP over the PAGE websocket only (no attachment to the
// extension or its service worker: a SW attachment keeps it alive). See V1-HEADED.md for protocol, expected behaviour and politeness.
//
// usage: node run_v1_headed.mjs --variant A|B|C --out <file.json> (--headed | --headless) [options]
//   --ext <dir>            probe extension (default: ./probe)
//   --targets <file>       pinned targets JSON (default: ./targets.json)
//   --tokens-per-file <n>  default 5      --reps <n> clicks per token per page load, default 6 (8 files x 5 x 6 = 240 hard-nav clicks)
//   --soft-reps <n>        default 2      clicks per token after each soft navigation
//   --idle-s <n>           wait before each click; default 40 for A (service worker idle-terminates), 3 for B and C
//   --cpu-throttle <n>     optional CDP CPU throttling rate; default off (1). The exact value is recorded.
//   --nav-delay-s <n>      minimum pause between page loads, default 20 (politeness)
//   --min-valid <n>        valid measurements required for exit 0, default 200
//   --cache-dir <dir>      source cache for pinned file contents (default <tmp>/cbx-v1h-src-cache); each file is fetched once with `gh api`
//   --cdp-port, --port     default 9333, 47835
// Exit: 0 ok; 1 error; 2 fewer valid measurements than --min-valid; 3 a negative control was ANSWERED or not refused for the expected reason; 4 github.com unavailable (BLOCKED).
// This harness does NOT decide the product requirement: it records observations; the JSON states conditions and n.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { THRESHOLD_MS, analyzeClicks } from "./stats.mjs";
import { TOKEN_RULE_ID, blobUrl, buildShardPayload, selectTokens, validateTargets } from "./tokens.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HARNESS_VERSION = "v1h-1";
const { values: a } = parseArgs({
  options: {
    variant: { type: "string" }, out: { type: "string" }, headed: { type: "boolean", default: false }, headless: { type: "boolean", default: false },
    ext: { type: "string", default: path.join(HERE, "probe") }, targets: { type: "string", default: path.join(HERE, "targets.json") },
    "tokens-per-file": { type: "string", default: "5" }, reps: { type: "string", default: "6" }, "soft-reps": { type: "string", default: "2" },
    "idle-s": { type: "string" }, "cpu-throttle": { type: "string", default: "1" }, "nav-delay-s": { type: "string", default: "20" },
    "min-valid": { type: "string", default: "200" }, "cache-dir": { type: "string", default: path.join(os.tmpdir(), "cbx-v1h-src-cache") },
    "cdp-port": { type: "string", default: "9333" }, port: { type: "string", default: "47835" },
  },
});
const die = (m, c = 1) => { console.error(m); process.exit(c); };
if (!["A", "B", "C"].includes(a.variant)) die("--variant must be A, B or C");
if (!a.out) die("--out required");
if (a.headed === a.headless) die("pass exactly one of --headed or --headless (explicit; the founder requirement is headed)");
const variant = a.variant, headed = a.headed;
const N = (k) => { const v = Number(a[k]); if (!Number.isFinite(v) || v < 0) die(`bad --${k}`); return v; };
const tokensPerFile = N("tokens-per-file"), reps = N("reps"), softReps = N("soft-reps"), navDelayS = N("nav-delay-s"), minValid = N("min-valid");
const idleS = a["idle-s"] !== undefined ? N("idle-s") : variant === "A" ? 40 : 3;
const throttle = N("cpu-throttle") || 1;
const PORT = N("port"), CDP = N("cdp-port");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let chromium; // only for the pinned Chromium executable path (Playwright must be resolvable; set PLAYWRIGHT_BROWSERS_PATH)
try { ({ chromium } = await import("playwright")); } catch (e) { die(`playwright not resolvable: ${e.message}`); }
const targetsRaw = fs.readFileSync(a.targets, "utf8");
const targets = JSON.parse(targetsRaw);
const problems = validateTargets(targets);
if (problems.length) die(`invalid targets: ${problems.join("; ")}`);
const byId = new Map(targets.files.map((f) => [f.id, f]));
const KEY = (f, sha = f.sha) => `shard:${f.repo}@${sha}:${f.path}`;

// ---- pinned sources (api.github.com contents API, once per file, cached) ----
fs.mkdirSync(a["cache-dir"], { recursive: true });
function fetchSource(f, sha = f.sha) {
  const cf = path.join(a["cache-dir"], `${f.repo.replace("/", "__")}@${sha}@${f.path.replaceAll("/", "__")}`);
  if (fs.existsSync(cf)) return fs.readFileSync(cf, "utf8");
  const src = execFileSync("gh", ["api", "-H", "Accept: application/vnd.github.raw", `repos/${f.repo}/contents/${f.path}?ref=${sha}`], { maxBuffer: 8e6 }).toString();
  fs.writeFileSync(cf, src);
  return src;
}

const plan = []; // per file: tokens + shard
const shards = {}; // key -> JSON string, served to the extension
for (const f of targets.files) {
  const source = fetchSource(f);
  const toks = selectTokens({ lang: f.lang, source, sha: f.sha, path: f.path, count: tokensPerFile });
  if (toks.length < tokensPerFile) die(`${f.id}: only ${toks.length} eligible tokens under ${TOKEN_RULE_ID}`);
  const { payload, real_entries, entries } = buildShardPayload({ repo: f.repo, sha: f.sha, path: f.path, lang: f.lang, source });
  const json = JSON.stringify(payload);
  shards[KEY(f)] = json;
  plan.push({ file: f, tokens: toks, shard_bytes: json.length, shard_entries: entries, shard_real_entries: real_entries, source_sha256: createHash("sha256").update(source).digest("hex"), json });
}
const planOf = (id) => plan.find((p) => p.file.id === id);
const controls = (targets.stale_controls ?? []).map((c) => {
  const f = byId.get(c.file), staleFile = { ...f, sha: c.stale_sha };
  const source = fetchSource(f, c.stale_sha);
  if (c.mode === "poisoned") shards[KEY(f, c.stale_sha)] = planOf(f.id).json; // pinned-sha payload planted under the stale key
  return { ...c, file: f, staleFile, tokens: selectTokens({ lang: f.lang, source, sha: c.stale_sha, path: f.path, count: 2 }) };
});

// ---- local server + browser ----
const events = [];
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  res.setHeader("access-control-allow-origin", "*");
  if (u.pathname === "/config") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ variant })); }
  if (u.pathname === "/shards.json") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify(shards)); }
  events.push({ t: Date.now(), ...Object.fromEntries(u.searchParams) }); res.end("ok");
}).listen(PORT, "127.0.0.1");

const prof = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v1h-"));
const WINDOW = "1600,1000";
const flags = [
  ...(headed ? [`--window-size=${WINDOW}`] : ["--headless=new"]),
  `--remote-debugging-port=${CDP}`, `--user-data-dir=${prof}`, `--disable-extensions-except=${a.ext}`, `--load-extension=${a.ext}`,
  "--no-first-run", "--no-default-browser-check", "--disable-features=DisableLoadExtensionCommandLineSwitch",
  // A headed window that macOS occludes or backgrounds gets throttled timers/rAF, which would contaminate the two-rAF metric.
  "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
];
const proc = spawn(chromium.executablePath(), [...flags, "about:blank"], { stdio: "ignore" });

const out = {
  harness: "run_v1_headed.mjs", harness_version: HARNESS_VERSION, variant, status: "RUNNING",
  conditions: {
    headed, headless: !headed, cpu_throttle_rate: throttle === 1 ? null : throttle, cpu_throttle_note: throttle === 1 ? "none (default)" : "CDP Emulation.setCPUThrottlingRate on the page target only; not the extension",
    idle_s_before_each_click: idleS, nav_delay_s: navDelayS, window_size: headed ? WINDOW : null, chrome_flags: flags.map((f) => f.replace(prof, "<profile>")),
    chromium_executable: chromium.executablePath(), platform: process.platform, os_release: os.release(), cpu: os.cpus()[0]?.model, cpu_count: os.cpus().length,
    total_mem_gib: Math.round((os.totalmem() / 2 ** 30) * 10) / 10, node: process.version, started_at: new Date().toISOString(),
    metric: "click event timeStamp -> two consecutive requestAnimationFrame callbacks after the result is applied (floor ~33 ms at 60 Hz)",
    threshold_ms: THRESHOLD_MS, tokens_per_file: tokensPerFile, reps, soft_reps: softReps, token_rule: TOKEN_RULE_ID,
    targets_file: path.basename(a.targets), targets_sha256: createHash("sha256").update(targetsRaw).digest("hex"),
    shard_note: "shard = unique def names -> def line, padded with pad_symbol_* to >= 1500 entries; payload carries repo, sha and path and is identity-checked on every lookup",
  },
  files: plan.map((p) => ({ id: p.file.id, repo: p.file.repo, sha: p.file.sha, path: p.file.path, lang: p.file.lang, url: blobUrl(p.file), source_sha256: p.source_sha256, shard_bytes: p.shard_bytes, shard_entries: p.shard_entries, shard_real_entries: p.shard_real_entries, tokens: p.tokens })),
  navigations: [], clicks: [], negative_controls: [], notes: [], stats: null,
};
try { out.conditions.harness_git_head = execFileSync("git", ["-C", HERE, "rev-parse", "HEAD"]).toString().trim(); } catch { out.conditions.harness_git_head = null; }
let exitCode = 1;
function finish(code) {
  out.status = code === 0 ? "COMPLETED" : `ENDED_RC_${code}`; out.finished_at = new Date().toISOString();
  try { out.stats = analyzeClicks(out.clicks); } catch (e) { out.notes.push(`stats failed: ${e.message}`); }
  fs.mkdirSync(path.dirname(path.resolve(a.out)), { recursive: true });
  fs.writeFileSync(a.out, JSON.stringify(out, null, 1));
  proc.kill(); srv.close(); try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
async function until(f, ms, what) { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await sleep(300); } }

try {
  await until(() => events.some((e) => e.name === "installed"), 60000, "extension install");
  out.conditions.browser = (await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json()).Browser;
  const tab = await (await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const cdp = (method, params = {}) => new Promise((ok) => { pend.set(++id, ok); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expression) => (await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
  await cdp("Page.enable"); await cdp("Page.bringToFront");
  if (throttle !== 1) await cdp("Emulation.setCPUThrottlingRate", { rate: throttle });

  let lastNavAt = 0, consecutiveNavFailures = 0, navSeq = 0;
  const politeWait = async () => { const wait = lastNavAt + navDelayS * 1000 - Date.now(); if (wait > 0) await sleep(wait); lastNavAt = Date.now(); };
  const readyFor = (f, sha = f.sha) => until(async () => (await ev("document.documentElement.dataset.cbxState")) === `ready-${variant}` && (await ev("document.documentElement.dataset.cbxKey")) === KEY(f, sha), 90000, `content script ready for ${f.id}@${sha.slice(0, 7)}`);
  const checkNotBlocked = async () => { const title = (await ev("document.title")) ?? ""; if (title.startsWith("Unicorn") || /rate limit|Too many requests/i.test(title)) { out.notes.push(`github-unavailable: page title ${JSON.stringify(title)}`); throw Object.assign(new Error("github-unavailable: GitHub served an error page; BLOCKED, not a measurement"), { rc: 4 }); } };

  async function hardNav(f, sha = f.sha, label = "hard") {
    await politeWait();
    const url = blobUrl({ ...f, sha }); const rec = { seq: ++navSeq, kind: label, url, started_at: new Date().toISOString() };
    out.navigations.push(rec);
    await ev("window.__cbxMark = 'pre-hard-nav'");
    await cdp("Page.navigate", { url }); await cdp("Page.bringToFront");
    try { await readyFor(f, sha); } catch (e) { rec.error = e.message; consecutiveNavFailures++; if (consecutiveNavFailures >= 2) throw new Error("two consecutive navigation failures; aborting (no retry storms against github.com)"); return false; }
    consecutiveNavFailures = 0;
    await checkNotBlocked();
    rec.full_reload = (await ev("window.__cbxMark === undefined")) === true; rec.page_title = await ev("document.title"); rec.ready_at = new Date().toISOString();
    return true;
  }

  async function softNav(from, to) {
    await politeWait();
    const rec = { seq: ++navSeq, kind: "soft", from: from.id, to: to.id, url: blobUrl(to), started_at: new Date().toISOString() };
    out.navigations.push(rec);
    const mark = `soft-${rec.seq}`;
    await ev(`window.__cbxMark = ${JSON.stringify(mark)}`);
    const href = `/${to.repo}/blob/${to.sha}/${to.path}`;
    rec.method = await ev(`(() => { const h = ${JSON.stringify(href)}; const a = document.querySelector('a[href="' + h + '"]'); if (a) { a.click(); return "file-tree-link"; } const x = document.createElement("a"); x.href = h; x.textContent = "cbx"; x.style.cssText = "position:fixed;left:0;top:0;opacity:0"; document.body.appendChild(x); x.click(); x.remove(); return "injected-anchor"; })()`);
    try { await readyFor(to); } catch (e) { rec.error = e.message; return false; }
    await checkNotBlocked();
    rec.soft_effective = (await ev(`window.__cbxMark === ${JSON.stringify(mark)}`)) === true; // marker survives only if the document was not reloaded
    rec.ready_at = new Date().toISOString();
    return true;
  }

  async function clickOnce(p, tok, meta) {
    const f = meta.file;
    await sleep(idleS * 1000);
    await ev("delete document.documentElement.dataset.cbxResult");
    const line = tok.usageLine;
    const settled = await ev(`(async () => { let last = null; const seen = []; for (let k = 0; k < 20; k++) { const row = document.getElementById("LC${line}"); if (!row) return { ok: false, seen, why: "no-row" }; row.scrollIntoView({ block: "center" }); await new Promise((r) => setTimeout(r, 500)); const t = Math.round(document.getElementById("LC${line}").getBoundingClientRect().top); seen.push(t); if (t === last && t > 20 && t < innerHeight - 40) return { ok: true, seen, innerHeight }; last = t; } return { ok: false, seen, innerHeight }; })()`);
    const rec = { ...meta.base, case: meta.case, file_id: f.id, lang: f.lang, repo: f.repo, path: f.path, sha: meta.sha, token: tok.word, def_line: tok.defLine, usage_line: line, shard_bytes: meta.shard_bytes, shard_entries: meta.shard_entries, round: meta.round, click_index_in_page: meta.index, first_click_after_navigation: meta.index === 1, idle_s: idleS };
    if (!settled?.ok) return { ...rec, error: "token row never settled in viewport" };
    await ev(`document.documentElement.dispatchEvent(new Event("cbx-refresh"))`);
    const pos = await ev(`(() => { const row = document.getElementById("LC${line}"); if (!row) return null; const re = new RegExp("(?<![\\\\w$])" + ${JSON.stringify(tok.word.replace(/[$.*+?^()[\]{}|\\]/g, "\\$&"))} + "(?![\\\\w$])"); const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const m = re.exec(n.textContent); if (m) { const r = document.createRange(); r.setStart(n, m.index + 1); r.setEnd(n, m.index + 2); const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } } return null; })()`);
    if (!pos) return { ...rec, error: "token not found in row" };
    const mod = process.platform === "darwin" ? 4 : 2;
    const wallStart = Date.now();
    for (const [type, extra] of [["mouseMoved", {}], ["mousePressed", { button: "left", clickCount: 1 }], ["mouseReleased", { button: "left", clickCount: 1 }]]) await cdp("Input.dispatchMouseEvent", { type, x: pos.x, y: pos.y, modifiers: mod, ...extra });
    const r = await until(() => ev("document.documentElement.dataset.cbxResult"), 15000, "result").catch(() => null);
    await sleep(500); // let a late sw_start report arrive before classifying
    const woke = events.filter((e) => e.name === "sw_start" && e.t >= wallStart - 50);
    const res = r ? JSON.parse(r) : { error: "no result" };
    await ev(`document.querySelectorAll('[style*="outline"]').forEach(e => e.style.outline = "")`);
    return { ...rec, ...res, correct: res.hit === tok.defLine, sw_woke: woke.length > 0, sw_start_events: woke.length, first_click_after_navigation_harness: meta.index === 1 };
  }

  async function visit(p, f, kase, repsN, sha = f.sha) {
    const meta0 = { file: f, case: kase, sha, shard_bytes: p.shard_bytes, shard_entries: p.shard_entries, base: {} };
    let index = 0;
    for (let round = 1; round <= repsN; round++) for (const tok of p.tokens) {
      const c = await clickOnce(p, tok, { ...meta0, round, index: ++index });
      out.clicks.push(c);
      if (out.clicks.length % 20 === 0) console.error(`[${variant}] ${out.clicks.length} clicks recorded`);
    }
  }

  // Phase 1: hard navigation, one page load per file; Phase 2 (soft navigation) runs right after the page of a pair's "from" file.
  for (const p of plan) {
    if (!(await hardNav(p.file))) { out.notes.push(`${p.file.id}: navigation failed, skipped`); continue; }
    await visit(p, p.file, "hard_nav", reps);
    for (const pair of (targets.soft_nav_pairs ?? []).filter((x) => x.from === p.file.id)) {
      const to = planOf(pair.to);
      if (!(await softNav(p.file, to.file))) { out.notes.push(`soft nav ${pair.from}->${pair.to} failed`); continue; }
      const nav = out.navigations.at(-1);
      // If the document was reloaded the case is not a soft navigation; label honestly and keep it out of the soft_nav group.
      await visit(to, to.file, nav.soft_effective ? "soft_nav" : "soft_nav_attempt_reloaded", softReps);
    }
  }

  // Phase 3: stale-SHA negative controls. Expected behaviour: REFUSED (no answer, no scroll), never ANSWERED.
  for (const c of controls) {
    const ok = await hardNav(c.file, c.stale_sha, `stale_control:${c.id}`);
    const rec = { id: c.id, mode: c.mode, file: c.file.id, stale_sha: c.stale_sha, expect: c.expect, expected_reason: c.mode === "absent" ? "no-shard-for-key" : "shard-identity-mismatch", clicks: [] };
    if (!ok) { rec.error = "navigation failed"; rec.pass = false; out.negative_controls.push(rec); continue; }
    let index = 0;
    for (const tok of c.tokens) {
      const sp = { tokens: [tok] };
      const cl = await clickOnce(sp, tok, { file: c.file, case: "stale_control", sha: c.stale_sha, shard_bytes: null, shard_entries: null, base: {}, round: 1, index: ++index });
      rec.clicks.push({ token: cl.token, outcome: cl.outcome ?? null, refused: cl.refused ?? null, hit: cl.hit ?? null, ms: cl.ms ?? null, error: cl.error ?? null });
    }
    rec.pass = rec.clicks.length > 0 && rec.clicks.every((k) => k.outcome === "REFUSED" && k.refused === rec.expected_reason && k.hit === null);
    out.negative_controls.push(rec);
  }

  const valid = out.clicks.filter((c) => !c.error && c.outcome === "ANSWERED" && c.correct === true).length;
  const controlsOk = out.negative_controls.length > 0 && out.negative_controls.every((n) => n.pass);
  out.summary = { valid_measurements: valid, min_valid: minValid, negative_controls_pass: controlsOk };
  exitCode = !controlsOk ? 3 : valid < minValid ? 2 : 0;
  finish(exitCode);
} catch (e) {
  out.notes.push(`ERROR ${e.message}`); finish(e.rc ?? 1);
}
