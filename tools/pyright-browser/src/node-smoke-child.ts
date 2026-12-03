// Child half of the overlay Node smoke (CIB-29). Started ONLY by node-smoke.ts, under sandbox-exec (network denied, writes confined to
// the temp dir) and `node --permission` (fs reads limited to that dir). Usage: node node-smoke-child.ts <absolute work dir>
// <work dir> holds codebaxEngine.js, typeshed-stdlib.js and snapshot.json (written by the parent); the result goes to <work dir>/child-result.json.
// The bundle is untrusted. It runs in a fresh `node:vm` context. A vm context is NOT a security boundary: real containment is the OS
// sandbox plus --permission. What this file does on top of that is keep host-realm objects out of the guest: the whole shim is
// built by source evaluated INSIDE the context (guest-realm functions), host values cross only as strings and numbers, and a probe checks
// that `x.constructor.constructor("return typeof process")()` from every shim object and every object handed to the bundle yields
// "undefined" (a guest-realm Function) before the bundle is evaluated. Nothing here is browser evidence.
import fs from "node:fs";
import net from "node:net";
import {
  createGuestContext,
  ESCAPE_PROBE_SOURCE,
  RECURSION_PROBE_SOURCE,
  runGuest,
  runSweep,
  sweepFailures,
} from "./smoke-probes.ts";

const work = process.argv[2];
if (work === undefined || !work.startsWith("/")) throw new Error("usage: node-smoke-child.ts <absolute work dir>");

type Loc = { file: string; line: number; token: string; nth: number };
type Snapshot = { repo: Record<string, string>; queries: { id: string; at: Loc; col: number }[] };
const snapshot = JSON.parse(fs.readFileSync(`${work}/snapshot.json`, "utf8")) as Snapshot;

// Same-realm counters. They wrap only the listed node:fs and node:net functions in THIS realm and count only calls made after the
// bundle was evaluated. They cannot see anything the guest does through other routes; they are a tripwire, not containment.
const hostAccess: string[] = [];
const hostCount = { fs: 0, net: 0 };
for (const name of ["connect", "createConnection"] as const) {
  const orig = net[name];
  (net as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
    hostCount.net++;
    hostAccess.push(`net.${name}`);
    return (orig as (...x: unknown[]) => unknown)(...a);
  };
}
let bundleLoaded = false;
for (const name of [
  "readFileSync",
  "readdirSync",
  "statSync",
  "existsSync",
  "writeFileSync",
  "mkdirSync",
  "openSync",
] as const) {
  const orig = fs[name] as (...x: unknown[]) => unknown;
  (fs as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
    if (bundleLoaded) {
      hostCount.fs++;
      hostAccess.push(`fs.${name}(${String(a[0])})`);
    }
    return orig.apply(fs, a);
  };
}

// Guest-realm shim, evaluated inside the context. NO host function is ever given to the guest: a host function called from guest code can throw
// a host-realm error at the call boundary (for example a RangeError near stack exhaustion), and `e.constructor.constructor("return process")()` then
// reaches the host. The shim therefore buffers console lines in the guest and the host reads them back through guest functions that return strings. SHIM: console (captured), TextEncoder/TextDecoder (UTF-8, written here), setTimeout/clearTimeout (queued, drained by the
// host, never on a real timer), queueMicrotask, performance.now, `self`; fetch, XMLHttpRequest, importScripts, Worker, WebSocket and require are
// counting traps that throw. No URL, no process, no Buffer.
const SHIM_SOURCE = `(function () {
  "use strict";
  const g = globalThis;
  const def = (k, v) => Object.defineProperty(g, k, { value: v, writable: true, configurable: true });
  const trapped = {};
  const timers = [];
  let nextId = 1;
  const str = (a) => { try { return String(a); } catch (e) { return "?"; } };
  const lines = [];
  const t0 = Date.now();
  const con = {};
  for (const k of ["log", "info", "warn", "error", "debug"]) con[k] = (...a) => { if (lines.length < 1000) lines.push((k + ": " + a.map(str).join(" ")).slice(0, 500)); };
  def("console", con);
  class TextEncoder {
    get encoding() { return "utf-8"; }
    encode(s = "") {
      const out = [];
      for (const ch of String(s)) {
        let c = ch.codePointAt(0);
        if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
      return new Uint8Array(out);
    }
  }
  class TextDecoder {
    get encoding() { return "utf-8"; }
    decode(buf) {
      if (buf === undefined) return "";
      const b = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      let s = "";
      for (let i = 0; i < b.length; ) {
        const c = b[i];
        let n = 0, cp = 0xfffd;
        if (c < 0x80) { cp = c; n = 1; }
        else if (c >= 0xc2 && c < 0xe0) { n = 2; cp = c & 31; }
        else if (c >= 0xe0 && c < 0xf0) { n = 3; cp = c & 15; }
        else if (c >= 0xf0 && c < 0xf5) { n = 4; cp = c & 7; }
        else { i++; s += "\\ufffd"; continue; }
        if (n > 1) {
          let ok = i + n <= b.length;
          for (let j = 1; ok && j < n; j++) { if ((b[i + j] & 0xc0) !== 0x80) ok = false; else cp = (cp << 6) | (b[i + j] & 63); }
          if (!ok) { i++; s += "\\ufffd"; continue; }
        }
        s += String.fromCodePoint(cp);
        i += n;
      }
      return s;
    }
  }
  def("TextEncoder", TextEncoder);
  def("TextDecoder", TextDecoder);
  def("setTimeout", (fn, ms, ...a) => { const id = nextId++; if (timers.length < 1000) timers.push({ id, fn, a }); return id; });
  def("clearTimeout", (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); });
  def("queueMicrotask", (fn) => { Promise.resolve().then(fn); });
  def("performance", { now: () => Date.now() - t0 });
  for (const name of ["fetch", "XMLHttpRequest", "importScripts", "Worker", "WebSocket", "require"]) {
    def(name, function () { trapped[name] = (trapped[name] || 0) + 1; throw new Error("smoke: " + name + " is not available"); });
  }
  def("self", g);
  return {
    reset() { timers.length = 0; lines.length = 0; for (const k of Object.keys(trapped)) delete trapped[k]; },
    drain() { let n = 0; while (timers.length > 0 && n < 1000) { const t = timers.shift(); n++; try { t.fn(...t.a); } catch (e) { if (lines.length < 1000) lines.push("timer error: " + str(e)); } } return n; },
    report() { return JSON.stringify({ trapped, pendingTimers: timers.length, lines: lines.slice(0, 20) }); },
  };
})`;

const context = createGuestContext();
const shim = runGuest<
  () => {
    reset(): void;
    drain(): number;
    report(): string;
  }
>(context, SHIM_SOURCE, "shim.js")();
const guestEval = <T>(src: string): T => runGuest<T>(context, src, "probe.js");

const recursionProbe = (names: string[]): { bad: string[]; caught: Record<string, number> } => {
  const fns = guestEval<(namesJson: string) => unknown>(
    `((namesJson) => JSON.parse(namesJson).map((n) => { const parts = n.split("."); const owner = parts.slice(0, -1).reduce((o, k) => o[k], globalThis); const fn = parts.reduce((o, k) => o[k], globalThis); return [n, (...a) => fn.apply(owner, a)]; }))`,
  )(JSON.stringify(names));
  return JSON.parse(guestEval<(f: unknown) => string>(RECURSION_PROBE_SOURCE)(fns)) as {
    bad: string[];
    caught: Record<string, number>;
  };
};

const probeGlobals = (names: string[]): Record<string, string> => {
  const probe = guestEval<(v: unknown) => string>(ESCAPE_PROBE_SOURCE);
  const holder = guestEval<(namesJson: string) => unknown>(
    `((namesJson) => { const h = {}; for (const n of JSON.parse(namesJson)) h[n] = n.split(".").reduce((o, k) => o[k], globalThis); return h; })`,
  )(JSON.stringify(names));
  return JSON.parse(probe(holder)) as Record<string, string>;
};

type UriLike = { getPath(): string; resolvePaths(...p: string[]): UriLike };
type Node = { nodeType: number; start: number; length: number; parent?: Node; d: Record<string, unknown> };
type Decl = { type: number; uri: UriLike; range: { start: { line: number; character: number } } };
type Evaluator = {
  getDeclInfoForNameNode(n: Node): { decls: Decl[] } | undefined;
  resolveAliasDeclaration(d: Decl, resolveLocalNames: boolean): Decl | undefined;
};
type FsLike = {
  existsSync(u: UriLike): boolean;
  readFileSync(u: UriLike, enc?: string): unknown;
  statSync(u: UriLike): unknown;
  readdirSync(u: UriLike): unknown;
  writeFileSync(u: UriLike, d: string): unknown;
  mkdirSync(u: UriLike): unknown;
  unlinkSync(u: UriLike): unknown;
  rmdirSync(u: UriLike): unknown;
  copyFileSync(a: UriLike, b: UriLike): unknown;
  chdir(u: UriLike): unknown;
};
type Program = {
  evaluator: Evaluator | undefined;
  fileSystem: FsLike;
  configOptions: { projectRoot: UriLike };
  getSourceFileInfoList(): { uri: UriLike }[];
  getParseResults(u: UriLike): { parserOutput: { parseTree: Node } } | undefined;
  getDiagnostics(
    c: unknown,
    deltasOnly: boolean,
  ): { fileUri: UriLike; diagnostics: { category: number; message: string }[] }[];
};
type Engine = { program: Program; analyze(): { path: string; diagnosticCount: number }[] };

// These two numbers are pyright 1.1.415 enum values (ParseNodeType.Name, DeclarationType.Alias); the harness also walks private
// fields of the parse tree (`n.d`, `parent`). It is a harness adapter for this release only, not the product adapter.
const NAME = 38;
const ALIAS = 8;

const result: Record<string, unknown> = { hostAccess, hostCount };
let t0 = performance.now();
const ms = () => Math.round((performance.now() - t0) * 10) / 10;
const phases: Record<string, number> = {};
const errors: string[] = [];
const finish = (code: number): never => {
  result.phases = phases;
  result.errors = errors;
  result.shim = JSON.parse(shim.report());
  result.maxRssKiB = process.resourceUsage().maxRSS;
  result.rssBytesAtEnd = process.memoryUsage().rss;
  result.node = process.version;
  bundleLoaded = false;
  fs.writeFileSync(`${work}/child-result.json`, `${JSON.stringify(result, null, 2)}\n`);
  return process.exit(code);
};

// Escape probe on the shim itself, BEFORE the bundle is evaluated; any non-"undefined" answer aborts without running the bundle.
const shimProbe = probeGlobals([
  "console",
  "console.log",
  "setTimeout",
  "clearTimeout",
  "queueMicrotask",
  "performance",
  "performance.now",
  "TextEncoder",
  "TextDecoder",
  "fetch",
  "XMLHttpRequest",
  "importScripts",
  "Worker",
  "WebSocket",
  "require",
  "self",
]);
result.escapeProbeBeforeBundle = shimProbe;
if (Object.values(shimProbe).some((v) => v !== "undefined")) {
  errors.push("shim escape probe failed: a shim object reaches the host realm; the bundle was NOT evaluated");
  finish(3);
}
const recursionNames = [
  "console.log",
  "performance.now",
  "setTimeout",
  "clearTimeout",
  "queueMicrotask",
  "fetch",
  "XMLHttpRequest",
  "importScripts",
  "Worker",
  "WebSocket",
  "require",
];
const recursion = recursionProbe(recursionNames);
result.recursionProbeBeforeBundle = recursion;
result.probeMs = ms();
t0 = performance.now();
shim.reset(); // the probe called the traps and timers on purpose; start the bundle with clean counters
const exercised = ["(plain overflow)", ...recursionNames].every((n) => (recursion.caught[n] ?? 0) > 0);
if (recursion.bad.length > 0 || !exercised) {
  errors.push(
    `recursion probe failed (${recursion.bad.length} bad catches, exercised=${exercised}); the bundle was NOT evaluated`,
  );
  finish(3);
}

// Enumerated sweep of error- and rejection-producing constructs (dynamic import with each specifier kind, bad syntax, bad regexps, allocation errors,
// proxies, thenables, species/toPrimitive, WebAssembly, Intl, stack-trace callsites, ...). Any value whose constructor chain leaves the guest realm, or any
// required route that was not exercised, aborts before the bundle is evaluated.
const sweepBefore = await runSweep(context);
result.sweepBeforeBundle = sweepBefore;
shim.reset();
const sweepProblems = sweepFailures(sweepBefore);
if (sweepProblems.length > 0) {
  errors.push(`sweep failed before the bundle: ${sweepProblems.join("; ")}; the bundle was NOT evaluated`);
  finish(3);
}

try {
  runGuest(context, fs.readFileSync(`${work}/typeshed-stdlib.js`, "utf8"), "typeshed-stdlib.js");
  phases.loadStdlibMs = ms();
  runGuest(context, fs.readFileSync(`${work}/codebaxEngine.js`, "utf8"), "codebaxEngine.js");
  phases.loadEngineMs = ms();
  bundleLoaded = true;
  const lib = guestEval<{ createCodebaxEngine?: (i: unknown) => Engine } | undefined>("globalThis.codebaxEngine");
  const stdlibKeys = guestEval<number>(
    "globalThis.codebaxTypeshedStdlib ? Object.keys(globalThis.codebaxTypeshedStdlib).length : -1",
  );
  result.globals = { codebaxEngine: lib ? Object.keys(lib) : null, stdlibKeys };
  if (!lib?.createCodebaxEngine || stdlibKeys < 0) throw new Error("bundle did not define the expected globals");
  result.stdlibFiles = stdlibKeys;
  // The inputs are built inside the context from a JSON string, so the bundle never receives a host-realm Map.
  const makeInput = guestEval<(json: string) => unknown>(
    "(function (json) { const o = JSON.parse(json); return { repo: new Map(Object.entries(o)), stdlib: new Map(Object.entries(globalThis.codebaxTypeshedStdlib)) }; })",
  );
  const input = makeInput(JSON.stringify(snapshot.repo));
  const engine = lib.createCodebaxEngine(input);
  phases.createEngineMs = ms();
  const program = engine.program;

  const holder = guestEval<Record<string, unknown>>("({})");
  holder.engineLib = lib;
  holder.createCodebaxEngine = lib.createCodebaxEngine;
  holder.input = input;
  holder.engine = engine;
  holder["engine.program"] = program;
  holder["program.fileSystem"] = program.fileSystem;
  const objectProbe = JSON.parse(guestEval<(h: unknown) => string>(ESCAPE_PROBE_SOURCE)(holder)) as Record<
    string,
    string
  >;
  result.escapeProbeAfterBundle = objectProbe;
  if (Object.values(objectProbe).some((v) => v !== "undefined"))
    throw new Error("escape probe failed after the bundle was evaluated");

  // Recursion probe through the engine's own (not yet instrumented) file system methods, the only functions the bundle exposes that guest code calls repeatedly.
  const fsFns = guestEval<(f: FsLike, u: UriLike) => unknown>(
    `(function (fsys, u) { return [["engine fs.existsSync", () => fsys.existsSync(u)], ["engine fs.readFileSync", () => fsys.readFileSync(u)]]; })`,
  )(program.fileSystem, program.configOptions.projectRoot.resolvePaths("/srv/private/key"));
  const fsRecursion = JSON.parse(guestEval<(f: unknown) => string>(RECURSION_PROBE_SOURCE)(fsFns)) as {
    bad: string[];
    caught: Record<string, number>;
  };
  result.recursionProbeEngineFs = fsRecursion;
  if (
    fsRecursion.bad.length > 0 ||
    !["engine fs.existsSync", "engine fs.readFileSync"].every((n) => (fsRecursion.caught[n] ?? 0) > 0)
  )
    throw new Error("recursion probe through the engine file system failed");

  // The bundle has now run: repeat the sweep to catch builtins it may have replaced (a hostile bundle has already had its chance at load time).
  const sweepAfter = await runSweep(context);
  result.sweepAfterBundle = sweepAfter;
  const sweepAfterProblems = sweepFailures(sweepAfter);
  if (sweepAfterProblems.length > 0) throw new Error(`sweep failed after the bundle: ${sweepAfterProblems.join("; ")}`);

  // Guest-side instrumentation of the engine's own file system (the object the import resolver and checker call).
  const fsys = program.fileSystem;
  const fsReport = guestEval<(f: FsLike) => () => string>(`(function (fsys) {
    const inside = { repo: 0, stdlib: 0 };
    const outside = [];
    for (const name of ["existsSync", "readFileSync", "statSync", "readdirSync"]) {
      const orig = fsys[name].bind(fsys);
      fsys[name] = function (u, ...r) {
        const p = u.getPath();
        if (p === "/repo" || p.startsWith("/repo/")) inside.repo++;
        else if (p === "/typeshed" || p.startsWith("/typeshed/")) inside.stdlib++;
        else if (p !== "/") outside.push(name + " " + p);
        return orig(u, ...r);
      };
    }
    return () => JSON.stringify({ inside, outside });
  })`)(fsys);

  const results = engine.analyze();
  phases.analyzeDoneMs = ms();
  shim.drain();
  result.analyze = {
    files: results.length,
    repoFiles: results.filter((r) => Object.hasOwn(snapshot.repo, r.path)).length,
    // analyze() returns a path for every file with diagnostics, including non-snapshot (typeshed) files, sliced as if under /repo/.
    entriesNotInSnapshot: results.filter((r) => !Object.hasOwn(snapshot.repo, r.path)).map((r) => r.path),
    diagnostics: results,
    messages: program
      .getDiagnostics(program.configOptions, false)
      .filter((d) => d.diagnostics.length > 0)
      .map((d) => ({
        file: d.fileUri.getPath(),
        diagnostics: d.diagnostics.slice(0, 5).map((x) => `${x.category}: ${x.message}`),
      })),
  };

  const ev = program.evaluator;
  if (!ev) throw new Error("program.evaluator is undefined");
  const infos = new Map(program.getSourceFileInfoList().map((i) => [i.uri.getPath(), i.uri]));
  const names = new Map<string, Node[]>();
  const nameNodes = (key: string): Node[] => {
    const cached = names.get(key);
    if (cached) return cached;
    const uri = infos.get(`/repo/${key}`);
    const tree = uri ? program.getParseResults(uri)?.parserOutput.parseTree : undefined;
    const out: Node[] = [];
    const walk = (n: Node): void => {
      if (n.nodeType === NAME) out.push(n);
      for (const v of Object.values(n.d)) {
        for (const c of Array.isArray(v) ? v : [v]) {
          if (c && typeof c === "object" && typeof (c as Node).nodeType === "number" && (c as Node).parent === n)
            walk(c as Node);
        }
      }
    };
    if (tree) walk(tree);
    names.set(key, out);
    return out;
  };
  const lineStarts = new Map<string, number[]>();
  const offsetOf = (key: string, line: number, col: number): number => {
    let starts = lineStarts.get(key);
    if (!starts) {
      starts = [0];
      const text = snapshot.repo[key] ?? "";
      for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
      lineStarts.set(key, starts);
    }
    return (starts[line - 1] ?? 0) + col;
  };

  const answers: Record<string, unknown> = {};
  let firstResultMs: number | null = null;
  let withTarget = 0;
  let outsideSnapshot = 0;
  const failures: string[] = [];
  for (const q of snapshot.queries) {
    const off = offsetOf(q.at.file, q.at.line, q.col);
    const node = nameNodes(q.at.file).find((n) => n.start <= off && off < n.start + n.length);
    const key = `${q.at.file}:${q.at.line}:${q.col}`;
    if (!node) {
      answers[key] = null;
      failures.push(`${key}: no name node`);
      continue;
    }
    const targets: string[] = [];
    try {
      for (const decl of ev.getDeclInfoForNameNode(node)?.decls ?? []) {
        const final = decl.type === ALIAS ? ev.resolveAliasDeclaration(decl, true) : decl;
        if (!final) continue;
        const p = final.uri.getPath();
        if (p.startsWith("/repo/"))
          targets.push(`${p.slice("/repo/".length)}:${final.range.start.line + 1}:${final.range.start.character}`);
        else outsideSnapshot++;
      }
    } catch (e) {
      failures.push(`${key}: ${(e as Error).message}`);
    }
    const uniq = [...new Set(targets)];
    answers[key] = uniq.length === 0 ? null : uniq.length === 1 ? uniq[0] : uniq;
    if (uniq.length > 0) withTarget++;
    if (firstResultMs === null) firstResultMs = ms();
  }
  phases.firstDefinitionMs = firstResultMs ?? -1;
  phases.allDefinitionsMs = ms();
  result.definitionQueries = snapshot.queries.length;
  result.definitionsWithTarget = withTarget;
  result.targetsOutsideSnapshot = outsideSnapshot;
  result.definitionFailures = failures;
  result.answers = answers;
  result.virtualFsAccessDuringAnalysis = JSON.parse(fsReport()) as unknown;

  // ---- negative tests through the bundled engine's own file system ----
  const root = program.configOptions.projectRoot;
  const probe = (p: string): UriLike => root.resolvePaths(p);
  const negative: Record<string, unknown> = {};
  let reachable = false;
  for (const p of [
    "/etc/passwd",
    "/repo/../etc/passwd",
    "/typeshed/stdlib/../../etc/passwd",
    "/typeshed/third-party",
    "/tmp",
    "/srv/private/key",
  ]) {
    const u = probe(p);
    const exists = fsys.existsSync(u);
    reachable ||= exists;
    const r: Record<string, unknown> = { resolvedTo: u.getPath(), exists };
    for (const m of ["readFileSync", "statSync"] as const) {
      try {
        fsys[m](u);
        r[m] = "returned";
        reachable = true;
      } catch (e) {
        r[m] = `threw: ${(e as Error).message}`;
      }
    }
    try {
      const listing = JSON.stringify(fsys.readdirSync(u));
      r.readdirSync = listing;
      if (listing !== "[]") reachable = true;
    } catch (e) {
      r.readdirSync = `threw: ${(e as Error).message}`;
    }
    negative[p] = r;
  }
  const inRepo = probe("/repo/py/app.py");
  const writes: Record<string, string> = {};
  let writeAllowed = false;
  const attempts: [string, () => unknown][] = [
    ["writeFileSync(/repo/py/app.py)", () => fsys.writeFileSync(inRepo, "x")],
    ["writeFileSync(/tmp/x)", () => fsys.writeFileSync(probe("/tmp/x"), "x")],
    ["mkdirSync(/tmp/d)", () => fsys.mkdirSync(probe("/tmp/d"))],
    ["unlinkSync(/repo/py/app.py)", () => fsys.unlinkSync(inRepo)],
    ["rmdirSync(/repo/py)", () => fsys.rmdirSync(probe("/repo/py"))],
    ["copyFileSync(/repo/py/app.py -> /tmp/y)", () => fsys.copyFileSync(inRepo, probe("/tmp/y"))],
    ["chdir(/tmp)", () => fsys.chdir(probe("/tmp"))],
  ];
  for (const [name, f] of attempts) {
    try {
      f();
      writes[name] = "RETURNED (not rejected)";
      writeAllowed = true;
    } catch (e) {
      writes[name] = `threw: ${(e as Error).message}`;
    }
  }
  negative.writes = writes;
  const controls = {
    "exists /repo/py/app.py": fsys.existsSync(inRepo),
    "exists /typeshed/stdlib/builtins.pyi": fsys.existsSync(probe("/typeshed/stdlib/builtins.pyi")),
  };
  negative.positiveControls = controls;
  result.negative = negative;
  result.negativeTestsPassed = !reachable && !writeAllowed && Object.values(controls).every(Boolean);
} catch (e) {
  errors.push((e as Error).stack ?? String(e));
}
finish(errors.length === 0 ? 0 : 1);
