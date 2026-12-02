// env: PIN_PLATFORM=Darwin|Linux|Windows injects pyrightconfig.json {pythonPlatform} into the browser snapshot only; CODEBAX_BENCH_DIR = dir with node_modules/playwright.
// usage: node run_pyright_fs.mjs <corpus-spike cache dir> <patched pyright browser dist dir> <native pyright npm package dir> <out dir>
// CIB-22: same repo snapshot -> (a) patched pyright browser worker (in-memory FS) and (b) native pyright langserver;
// same LSP definition/references queries; compare position by position. Never executes repo code.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { staticServer } from "../../mvp0/serve.mjs";

const benchDir = process.env.CODEBAX_BENCH_DIR ?? path.join(os.homedir(), ".cache/codebax-toolchain/bench");
const { chromium } = createRequire(path.join(benchDir, "x.js"))("playwright");
const [cache, browserDist, nativeDist, outDir] = process.argv.slice(2);
const MAX_REFS = 50;
const TIMEOUT_MS = 60000;
fs.mkdirSync(outDir, { recursive: true });

// ---- generic LSP client over a transport {send(msg), onmessage}
function lspClient(transport) {
  let id = 0;
  const pending = new Map();
  let readyResolve;
  const ready = new Promise((r) => (readyResolve = r));
  transport.onmessage = (m) => {
    if (m.method === "pyright/ready") readyResolve();
    else if (m.method && m.id !== undefined) {
      const result = m.method === "workspace/configuration" ? m.params.items.map(() => ({})) : null;
      transport.send({ jsonrpc: "2.0", id: m.id, result });
    } else if (m.id !== undefined && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.resolve({ error: m.error.message });
      else p.resolve({ result: m.result });
    }
  };
  return {
    ready,
    request(method, params) {
      return new Promise((resolve) => {
        const i = ++id;
        const timer = setTimeout(() => {
          pending.delete(i);
          resolve({ error: "timeout" });
        }, TIMEOUT_MS);
        pending.set(i, { resolve, timer });
        transport.send({ jsonrpc: "2.0", id: i, method, params });
      });
    },
    notify(method, params) {
      transport.send({ jsonrpc: "2.0", method, params });
    },
  };
}

function nativeTransport(langserverJs, cwd) {
  // PATH without any python so native pyright cannot pick up site-packages (the browser has none).
  const env = { PATH: path.dirname(process.execPath), HOME: os.tmpdir() };
  const child = spawn(process.execPath, [langserverJs, "--stdio"], { cwd, env, stdio: ["pipe", "pipe", "inherit"] });
  const t = { onmessage: () => {}, child, send(msg) {
    const body = Buffer.from(JSON.stringify(msg), "utf8");
    child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    child.stdin.write(body);
  } };
  let buf = Buffer.alloc(0);
  child.stdout.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const he = buf.indexOf("\r\n\r\n");
      if (he < 0) return;
      const m = /Content-Length: (\d+)/i.exec(buf.subarray(0, he).toString());
      const len = Number(m[1]);
      if (buf.length < he + 4 + len) return;
      const msg = JSON.parse(buf.subarray(he + 4, he + 4 + len).toString("utf8"));
      buf = buf.subarray(he + 4 + len);
      t.onmessage(msg);
    }
  });
  return t;
}

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
function typeshedIndex(dir) {
  const idx = new Map();
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.name.endsWith(".pyi")) idx.set(r, sha(fs.readFileSync(p)));
    }
  };
  walk(dir, "");
  return idx;
}
const tsNative = typeshedIndex(path.join(nativeDist, "dist", "typeshed-fallback"));
const tsBrowser = typeshedIndex(path.join(browserDist, "typeshed-fallback"));
const nativeVersion = JSON.parse(fs.readFileSync(path.join(nativeDist, "package.json"), "utf8")).version;

function normUri(uri, rootUri) {
  const root = `${rootUri}/`;
  if (uri.startsWith(root)) return decodeURIComponent(uri.slice(root.length));
  const i = uri.indexOf("typeshed-fallback/");
  if (i >= 0) return `typeshed:${uri.slice(i + "typeshed-fallback/".length)}`;
  return `ext:${uri}`;
}
const normLocs = (res, rootUri) => {
  if (res.error) return { error: res.error };
  let x = res.result;
  x = Array.isArray(x) ? x : x ? [x] : [];
  const locs = x.map((y) => {
    const uri = y.targetUri ?? y.uri;
    const r = y.targetSelectionRange ?? y.range;
    return `${normUri(uri, rootUri)}:${r.start.line}:${r.start.character}-${r.end.line}:${r.end.character}`;
  });
  return { locs: [...new Set(locs)].sort() };
};

async function runEngine(engine, repoDir, files, occ, root, refSites) {
  // refSites: null => derive from this engine's definition results (native), else given list of {file,line,char}
  // browser: repo lives at /<dir> in the in-memory FS; native: the real snapshot directory (same file content)
  const rootUri = engine === "browser" ? `file:///${root}` : pathToFileURL(path.join(cache, repoDir, "snapshot")).href;
  const t0 = performance.now();
  let tr, closer, page, browser, srv, heapSamples = [];
  if (engine === "browser") {
    srv = await staticServer({ "/": browserDist }, { index: "<html><body>pyright</body></html>" });
    const base = `http://127.0.0.1:${srv.address().port}`;
    browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
    page = await browser.newPage();
    const inbox = [];
    tr = { onmessage: () => {}, send: (m) => void page.evaluate((x) => window.__w.postMessage(x), m) };
    await page.exposeFunction("__fromWorker", (m) => tr.onmessage(m));
    await page.goto(`${base}/`);
    await page.evaluate((b) => { window.__w = new Worker(`${b}/worker.js`); window.__w.onmessage = (e) => window.__fromWorker(e.data); }, base);
    void inbox;
    closer = async () => { await browser.close(); srv.close(); };
  } else {
    tr = nativeTransport(path.join(nativeDist, "langserver.index.js"), path.join(cache, repoDir, "snapshot"));
    closer = async () => { tr.child.kill(); };
  }
  const c = lspClient(tr);
  if (engine === "browser") await c.ready; // native pyright sends no ready notification
  const tReady = performance.now() - t0;
  // Peak JS heap of the worker: Runtime.getHeapUsage over the browser CDP session (performance.memory is absent in workers).
  let heapCall = null;
  if (browser) {
    try {
      const bs = await browser.newBrowserCDPSession();
      const { targetInfos } = await bs.send("Target.getTargets");
      const wt = targetInfos.find((x) => x.type === "worker");
      const { sessionId } = await bs.send("Target.attachToTarget", { targetId: wt.targetId, flatten: false });
      const waiters = new Map();
      bs.on("Target.receivedMessageFromTarget", (e) => { const m = JSON.parse(e.message); waiters.get(m.id)?.(m); });
      let n = 0;
      heapCall = () => new Promise((r) => { const i = ++n; waiters.set(i, r); void bs.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id: i, method: "Runtime.getHeapUsage" }) }); });
    } catch { /* heap not measurable */ }
  }
  const sampleHeap = async () => {
    if (!heapCall) return;
    try { heapSamples.push((await heapCall()).result.usedSize); } catch { /* ignore */ }
  };
  let snapshotMs = null;
  if (engine === "browser") {
    const map = {};
    for (const [rel, text] of Object.entries(files)) map[`${root}/${rel}`] = text;
    // The browser host cannot detect a platform (=> sys.platform checks are not narrowed); optionally inject one.
    if (process.env.PIN_PLATFORM) map[`${root}/pyrightconfig.json`] = JSON.stringify({ pythonPlatform: process.env.PIN_PLATFORM });
    const s0 = performance.now();
    const r = await c.request("codebax/setSnapshot", map);
    snapshotMs = performance.now() - s0;
    if (r.error || r.result !== Object.keys(map).length) throw new Error(`setSnapshot failed: ${JSON.stringify(r)}`);
  }
  const init = await c.request("initialize", { processId: null, rootUri, workspaceFolders: [{ uri: rootUri, name: "w" }], capabilities: { workspace: { configuration: true }, textDocument: { definition: { linkSupport: false }, references: {} } } });
  if (init.error) throw new Error(`initialize: ${init.error}`);
  c.notify("initialized", {});
  const uriOf = (f) => `${rootUri}/${f}`;
  for (const [rel, text] of Object.entries(files)) c.notify("textDocument/didOpen", { textDocument: { uri: uriOf(rel), languageId: "python", version: 1, text } });
  const defs = [], refs = [], lat = [];
  await sampleHeap();
  for (const [i, o] of occ.entries()) {
    const q0 = performance.now();
    const res = await c.request("textDocument/definition", { textDocument: { uri: uriOf(o.file) }, position: { line: o.line, character: o.char } });
    lat.push(performance.now() - q0);
    defs.push(normLocs(res, rootUri));
    if (i % 10 === 0) await sampleHeap();
  }
  let sites = refSites;
  if (!sites) {
    sites = [];
    const seen = new Set();
    for (const d of defs) for (const l of d.locs ?? []) {
      const m = /^(.*):(\d+):(\d+)-\d+:\d+$/.exec(l);
      if (!m || m[1].startsWith("typeshed:") || m[1].startsWith("ext:") || !(m[1] in files) || seen.has(l)) continue;
      seen.add(l);
      sites.push({ file: m[1], line: +m[2], char: +m[3] });
    }
    sites = sites.slice(0, MAX_REFS);
  }
  const rlat = [];
  for (const s of sites) {
    const q0 = performance.now();
    const res = await c.request("textDocument/references", { textDocument: { uri: uriOf(s.file) }, position: { line: s.line, character: s.char }, context: { includeDeclaration: true } });
    rlat.push(performance.now() - q0);
    refs.push(normLocs(res, rootUri));
    await sampleHeap();
  }
  await sampleHeap();
  const heapPeak = heapSamples.filter((x) => typeof x === "number");
  await closer();
  const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
  return { defs, refs, sites, tReady, snapshotMs, defMedianMs: med(lat), refMedianMs: med(rlat), peakJsHeapSampledBytes: heapPeak.length ? Math.max(...heapPeak) : null };
}

// ---- comparison
function classify(a, b, kind) {
  // a = native, b = browser (loc lists)
  if (a.error || b.error) return { cat: "error", cause: `native=${a.error ?? "ok"} browser=${b.error ?? "ok"}` };
  const A = a.locs, B = b.locs;
  if (A.length === B.length && A.every((x, i) => x === B[i])) return { cat: A.length ? "identical" : "identical-both-abstain" };
  if (!A.length) return { cat: "native-abstains", cause: "native empty, browser non-empty" };
  if (!B.length) {
    const stub = A.some((x) => x.startsWith("typeshed:stubs/"));
    return { cat: "browser-abstains", cause: stub ? "third-party stub bundled in native typeshed (stubs/) absent from browser build" : "undetermined" };
  }
  // both non-empty and different
  const causes = new Set();
  const strip = (x) => x.replace(/:\d+:\d+-\d+:\d+$/, "");
  const fa = A.map(strip), fb = B.map(strip);
  if (fa.length === fb.length && fa.every((x, i) => x === fb[i]) && fa.every((x) => x.startsWith("typeshed:"))) {
    const same = fa.every((x) => { const p = x.slice(9); return tsNative.get(p) === tsBrowser.get(p); });
    causes.add(same ? "same typeshed file content, different position (undetermined)" : "typeshed file content differs between native 1.1.414 bundle and browser (1.1.415-dev) bundle");
  } else if (fa.every((x) => x.startsWith("typeshed:")) && fb.every((x) => x.startsWith("typeshed:"))) {
    causes.add(`typeshed layout/revision differs (${kind})`);
  } else causes.add("undetermined");
  return { cat: "differs", cause: [...causes].join("; ") };
}

const manifest = JSON.parse(fs.readFileSync(path.join(cache, "manifest.json"), "utf8")).filter((m) => m.status === "ok");
const summary = { nativeVersion, browserDist, repos: [] };
for (const m of manifest) {
  const q = JSON.parse(fs.readFileSync(path.join(cache, m.dir, "queries.json"), "utf8"));
  const snap = path.join(cache, m.dir, "snapshot");
  const files = {};
  const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else files[r] = fs.readFileSync(path.join(d, e.name), "utf8"); } };
  walk(snap, "");
  const root = m.dir;
  console.log(`== ${m.repo} files=${Object.keys(files).length} occ=${q.occurrences.length}`);
  const nat = await runEngine("native", m.dir, files, q.occurrences, root, null);
  const bro = await runEngine("browser", m.dir, files, q.occurrences, root, nat.sites);
  const diffs = [];
  const counts = { def: {}, ref: {} };
  const bump = (k, cat) => { counts[k][cat] = (counts[k][cat] ?? 0) + 1; };
  q.occurrences.forEach((o, i) => {
    const r = classify(nat.defs[i], bro.defs[i], "def");
    bump("def", r.cat);
    if (!r.cat.startsWith("identical")) diffs.push({ kind: "definition", at: `${o.file}:${o.line + 1}:${o.char}`, name: o.name, native: nat.defs[i], browser: bro.defs[i], ...r });
  });
  nat.sites.forEach((s, i) => {
    const r = classify(nat.refs[i], bro.refs[i], "ref");
    bump("ref", r.cat);
    if (!r.cat.startsWith("identical")) diffs.push({ kind: "references", at: `${s.file}:${s.line + 1}:${s.char}`, native: nat.refs[i], browser: bro.refs[i], ...r });
  });
  const rec = { repo: m.repo, sha: m.sha, files: Object.keys(files).length, occurrences: q.occurrences.length, refSites: nat.sites.length, counts,
    native: { readyMs: nat.tReady, defMedianMs: nat.defMedianMs, refMedianMs: nat.refMedianMs },
    browser: { workerReadyMs: bro.tReady, setSnapshotMs: bro.snapshotMs, defMedianMs: bro.defMedianMs, refMedianMs: bro.refMedianMs, peakJsHeapSampledBytes: bro.peakJsHeapSampledBytes },
    nativeDefAbstain: nat.defs.filter((d) => d.locs && !d.locs.length).length, nativeInRepoDefs: nat.defs.filter((d) => d.locs?.some((l) => !l.startsWith("typeshed:") && !l.startsWith("ext:"))).length };
  summary.repos.push(rec);
  fs.writeFileSync(path.join(outDir, `${m.dir}.diffs.json`), JSON.stringify(diffs, null, 1));
  fs.writeFileSync(path.join(outDir, `${m.dir}.raw.json`), JSON.stringify({ nat, bro }, null, 0));
  console.log(JSON.stringify(rec));
}
fs.writeFileSync(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 1));
