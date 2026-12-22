// CIB-121: static bundle-graph measurement of lazy loading and language isolation over a BUILT extension directory.
// Read-only: it lists files, parses import/Worker/importScripts edges as text and never executes the output. It is a text-level
// heuristic (minified bundles, no module-graph engine); it proves what the built bytes can reach, not what a browser did.
// Usage: node tools/tooling-checks/lazyGraph.mjs <build-dir> [--json]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

export const PY_WORKER = "pyWorker.js";
export const PY_ENGINE = ["pyright/codebaxEngine.js", "pyright/typeshed-stdlib.js"];
/** A built file holding the TypeScript compiler API surface. Both names appear in the compiler and in no other shipped code. */
const TS_MARKERS = ["createSourceFile", "createProgram"];

const STATIC_IMPORT = /(?:^|[;}\s)])import\s*(?:[\w$*{}\s,]*?\bfrom\s*)?["']([^"'\n]+)["']/g;
const REEXPORT = /\bexport\s*(?:\*|\{[^}]*\})\s*from\s*["']([^"'\n]+)["']/g;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*["']([^"'\n]+)["']/g;
const WORKER = /\bnew\s+(?:Shared)?Worker\s*\(\s*["'`]([^"'`\n]+)["'`]/g;
const IMPORT_SCRIPTS = /\bimportScripts\s*\(([^)]*)\)/g;
const STRING = /["'`]([^"'`\n]+)["'`]/g;
const HTML_SCRIPT = /<script\b[^>]*\bsrc=["']([^"']+)["']/gi;

const isJs = (p) => /\.(?:m?js)$/.test(p);
const matches = (re, text) => Array.from(text.matchAll(re), (m) => m);

function resolveRef(from, ref) {
  if (/^[a-z]+:/i.test(ref)) return undefined;
  const clean = ref.split(/[?#]/)[0];
  const abs = clean.startsWith("/") ? clean.slice(1) : path.posix.join(path.posix.dirname(from), clean);
  return path.posix.normalize(abs);
}

/** assets: Map<publishedPath, Uint8Array>. Returns edges per file split into static and lazy kinds. */
export function buildGraph(assets) {
  const paths = new Set(assets.keys());
  const dec = new TextDecoder();
  const edges = new Map();
  for (const [p, bytes] of assets) {
    const out = { static: new Set(), lazy: new Set() };
    edges.set(p, out);
    if (!isJs(p) && !p.endsWith(".html")) continue;
    const text = dec.decode(bytes);
    const add = (kind, ref) => {
      const r = resolveRef(p, ref);
      if (r !== undefined && paths.has(r) && r !== p) out[kind].add(r);
    };
    if (p.endsWith(".html")) {
      for (const m of matches(HTML_SCRIPT, text)) add("static", m[1]);
      continue;
    }
    const lazyRefs = new Set();
    for (const m of matches(DYNAMIC_IMPORT, text)) lazyRefs.add(m[1]);
    for (const m of matches(WORKER, text)) lazyRefs.add(m[1]);
    for (const m of matches(IMPORT_SCRIPTS, text)) for (const s of matches(STRING, m[1])) lazyRefs.add(s[1]);
    for (const ref of lazyRefs) add("lazy", ref);
    for (const m of matches(STATIC_IMPORT, text)) add("static", m[1]);
    for (const m of matches(REEXPORT, text)) add("static", m[1]);
    // Any other string literal naming a built file (e.g. a runtime URL) is a lazy reference, never a static one.
    for (const m of matches(STRING, text)) {
      add("lazy", m[1]);
      if (!/^[./]/.test(m[1])) add("lazy", `/${m[1]}`);
    }
  }
  return edges;
}

/** Entry files that load with the extension or a page: manifest scripts, and html pages (with their script tags). */
export function entryPoints(assets) {
  const dec = new TextDecoder();
  const m = assets.get("manifest.json");
  const manifest = m ? JSON.parse(dec.decode(m)) : {};
  const content = (manifest.content_scripts ?? []).flatMap((c) => c.js ?? []);
  const background = [manifest.background?.service_worker].filter(Boolean);
  const pages = [...assets.keys()].filter((p) => p.endsWith(".html"));
  const missing = {
    content: content.filter((r) => !assets.has(r)),
    background: background.filter((r) => !assets.has(r)),
  };
  return { content, background, pages, missing };
}

function closure(edges, roots, kinds) {
  const seen = new Set();
  const stack = roots.filter((r) => edges.has(r));
  while (stack.length > 0) {
    const cur = stack.pop();
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const k of kinds) for (const n of edges.get(cur)?.[k] ?? []) stack.push(n);
  }
  return seen;
}

export function hasTsMarkers(p, assets) {
  if (!isJs(p)) return false;
  const t = new TextDecoder().decode(assets.get(p));
  return TS_MARKERS.every((k) => t.includes(k));
}

export function roleOf(p, assets) {
  if (p === PY_WORKER) return "python-worker";
  if (PY_ENGINE.includes(p)) return "python-engine";
  return hasTsMarkers(p, assets) ? "typescript" : "other";
}

const row = (assets, p) => ({
  path: p,
  role: roleOf(p, assets),
  raw: assets.get(p).length,
  gzip: zlib.gzipSync(assets.get(p), { level: 9 }).length,
});

/** Checks return PASS or FAIL with the offending paths; a check whose subject is missing is NOT_VERIFIED, never PASS. */
export function measure(assets) {
  const edges = buildGraph(assets);
  const { content, background, pages, missing } = entryPoints(assets);
  const analyzer = (p) => roleOf(p, assets) !== "other";
  const staticOnly = ["static"];
  const pageLoad = closure(edges, content, staticOnly); // what a visited page pulls in without any lazy edge
  const pageLoadAll = closure(edges, content, ["static", "lazy"]);
  const swInitial = closure(edges, background, staticOnly);
  const extInitial = closure(edges, [...content, ...background, ...pages], staticOnly);
  const allFiles = [...assets.keys()].filter((p) => isJs(p));
  const engineFiles = PY_ENGINE.filter((p) => assets.has(p));
  const results = [];
  const check = (id, claim, fn) => {
    const r = fn();
    results.push({ id, claim, status: r.status, offenders: r.offenders ?? [], note: r.note ?? "" });
  };
  const noneOf = (set, pred) => [...set].filter(pred);
  const verdict = (offenders) => ({ status: offenders.length === 0 ? "PASS" : "FAIL", offenders });
  // Offenders found in the roots that are present stay FAIL. With none found, a declared root absent from the build means the
  // graph is incomplete, so the result is NOT_VERIFIED naming each absent root, never PASS.
  const verdictOver = (offenders, absent) =>
    offenders.length > 0 || absent.length === 0
      ? verdict(offenders)
      : { status: "NOT_VERIFIED", note: `declared root absent from build: ${absent.join(", ")}` };

  check("A1", "page-load graph (content scripts, static edges) holds no analyzer file", () => {
    if (content.length === 0) return { status: "NOT_VERIFIED", note: "manifest names no content script" };
    return verdictOver(noneOf(pageLoad, analyzer), missing.content);
  });
  check(
    "A2",
    "page-load graph, even following lazy edges, reaches no TypeScript compiler or Python engine file",
    () => {
      if (content.length === 0) return { status: "NOT_VERIFIED", note: "manifest names no content script" };
      return verdictOver(
        noneOf(pageLoadAll, (p) => ["typescript", "python-engine", "python-worker"].includes(roleOf(p, assets))),
        missing.content,
      );
    },
  );
  check("A3", "service-worker initial graph (static edges) holds no analyzer file", () => {
    if (background.length === 0) return { status: "NOT_VERIFIED", note: "manifest names no service worker" };
    return verdictOver(noneOf(swInitial, analyzer), missing.background);
  });
  check("A4", "Python worker and engine files are not on any statically reachable initial path", () => {
    const present = [PY_WORKER, ...engineFiles].filter((p) => assets.has(p));
    const offenders = present.filter((p) => extInitial.has(p));
    // A present engine or worker on an initial path is FAIL even when the worker (or a root) is absent from the build.
    if (offenders.length > 0) return verdict(offenders);
    if (!assets.has(PY_WORKER)) return { status: "NOT_VERIFIED", note: `${PY_WORKER} absent from build` };
    return verdictOver(offenders, [...missing.content, ...missing.background]);
  });
  check("A5", "Python worker file is reached only through a lazy (Worker) edge, from exactly one file", () => {
    if (!assets.has(PY_WORKER)) return { status: "NOT_VERIFIED", note: `${PY_WORKER} absent from build` };
    const lazyFrom = allFiles.filter((f) => edges.get(f).lazy.has(PY_WORKER));
    const staticFrom = allFiles.filter((f) => edges.get(f).static.has(PY_WORKER));
    return verdict([
      ...staticFrom,
      ...(lazyFrom.length === 1 ? [] : lazyFrom.length === 0 ? ["(no lazy reference)"] : lazyFrom),
    ]);
  });
  check("A6", "Python engine files are named only by the Python worker", () => {
    if (engineFiles.length === 0)
      return { status: "NOT_VERIFIED", note: "engine not in this build (engine-less flavour)" };
    return verdict(
      allFiles.filter(
        (f) => f !== PY_WORKER && engineFiles.some((e) => edges.get(f).lazy.has(e) || edges.get(f).static.has(e)),
      ),
    );
  });
  check("A7", "Python worker static+lazy closure holds no TypeScript compiler file", () => {
    if (!assets.has(PY_WORKER)) return { status: "NOT_VERIFIED", note: `${PY_WORKER} absent from build` };
    return verdict(noneOf(closure(edges, [PY_WORKER], ["static", "lazy"]), (p) => hasTsMarkers(p, assets)));
  });
  check("A8", "TypeScript compiler file names no Python engine or worker file as a static dependency", () => {
    const ts = allFiles.filter((p) => roleOf(p, assets) === "typescript");
    if (ts.length === 0) return { status: "NOT_VERIFIED", note: "no file carries the TypeScript compiler markers" };
    return verdict(ts.flatMap((f) => [...edges.get(f).static].filter((n) => n === PY_WORKER || PY_ENGINE.includes(n))));
  });
  check("A9", "Python worker file has at most one importScripts call (one engine load site)", () => {
    if (!assets.has(PY_WORKER)) return { status: "NOT_VERIFIED", note: `${PY_WORKER} absent from build` };
    const n = matches(IMPORT_SCRIPTS, new TextDecoder().decode(assets.get(PY_WORKER))).length;
    return n <= 1 ? { status: "PASS", offenders: [] } : { status: "FAIL", offenders: [`${n} importScripts calls`] };
  });

  const initial = new Set(extInitial);
  const files = [...assets.keys()]
    .filter(isJs)
    .sort()
    .map((p) => ({ ...row(assets, p), initial: initial.has(p) }));
  const totals = {};
  for (const f of files) {
    totals[f.role] ??= { initialRaw: 0, initialGzip: 0, lazyRaw: 0, lazyGzip: 0 };
    const t = totals[f.role];
    t[f.initial ? "initialRaw" : "lazyRaw"] += f.raw;
    t[f.initial ? "initialGzip" : "lazyGzip"] += f.gzip;
  }
  return { results, files, totals, engineInBuild: engineFiles.length > 0 };
}

export function readDir(root, dir = ".") {
  const out = new Map();
  for (const d of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, d.name).replace(/^\.\//, "");
    if (d.isSymbolicLink()) continue;
    if (d.isDirectory()) for (const [k, v] of readDir(root, rel)) out.set(k, v);
    else if (d.isFile()) out.set(rel, new Uint8Array(fs.readFileSync(path.join(root, rel))));
  }
  return out;
}

function main() {
  const [dir, ...flags] = process.argv.slice(2);
  if (!dir) throw new Error("usage: lazyGraph.mjs <build-dir> [--json]");
  const report = measure(readDir(dir));
  if (flags.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else {
    for (const r of report.results)
      console.log(
        `${r.status}\t${r.id}\t${r.claim}${r.offenders.length ? ` :: ${r.offenders.join(", ")}` : ""}${r.note ? ` (${r.note})` : ""}`,
      );
    for (const f of report.files)
      console.log(`${f.initial ? "initial" : "lazy   "}\t${f.role}\t${f.raw}\t${f.gzip}\t${f.path}`);
  }
  if (report.results.some((r) => r.status === "FAIL")) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
