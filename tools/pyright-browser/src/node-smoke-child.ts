// Child half of the overlay Node smoke (CIB-29). Started ONLY by node-smoke.ts, under sandbox-exec (network denied, writes confined to
// the temp dir) and `node --permission` (fs reads limited to that dir). Usage: node node-smoke-child.ts <work dir>
// <work dir> holds codebaxEngine.js, typeshed-stdlib.js and snapshot.json (written by the parent); the result goes to <work dir>/child-result.json.
// The bundle is untrusted: it runs in a fresh `node:vm` context whose only globals are the shim listed in SHIM below. A vm context is
// NOT a security boundary; the sandbox and the permission model are. Nothing here is browser evidence: it is a Node run of the bundle.
import fs from "node:fs";
import net from "node:net";
import vm from "node:vm";

const work = process.argv[2];
if (work === undefined || !work.startsWith("/")) throw new Error("usage: node-smoke-child.ts <absolute work dir>");

type Loc = { file: string; line: number; token: string; nth: number };
type Snapshot = { repo: Record<string, string>; queries: { id: string; at: Loc }[] };
const snapshot = JSON.parse(fs.readFileSync(`${work}/snapshot.json`, "utf8")) as Snapshot;

// ---- host-side instrumentation: the bundle has no `require`, so every count here is expected to stay 0 ----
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
// Only reads after the bundle starts count: the parent-provided files were read before this point.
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

// ---- the shim: everything the bundle can see besides the JS builtins ----
const trapped: Record<string, number> = {};
const trap = (name: string) => () => {
  trapped[name] = (trapped[name] ?? 0) + 1;
  throw new Error(`smoke: ${name} is not available`);
};
const consoleLines: string[] = [];
const shimConsole = Object.fromEntries(
  ["log", "info", "warn", "error", "debug"].map((k) => [
    k,
    (...a: unknown[]) => consoleLines.push(`${k}: ${a.map(String).join(" ")}`),
  ]),
);
// SHIM (documented in docs/discovery/py-engine/OVERLAY-NODE-SMOKE.md): console (captured), TextEncoder/TextDecoder, URL/URLSearchParams,
// setTimeout/clearTimeout/queueMicrotask, performance, and `self` pointing at the context itself. fetch, XMLHttpRequest, importScripts,
// Worker, WebSocket and require are defined as counting traps that throw. Nothing else.
const sandbox: Record<string, unknown> = {
  console: shimConsole,
  TextEncoder,
  TextDecoder,
  URL,
  URLSearchParams,
  setTimeout,
  clearTimeout,
  queueMicrotask,
  performance,
  fetch: trap("fetch"),
  XMLHttpRequest: trap("XMLHttpRequest"),
  importScripts: trap("importScripts"),
  Worker: trap("Worker"),
  WebSocket: trap("WebSocket"),
  require: trap("require"),
};
const context = vm.createContext(sandbox);
sandbox.self = context;

// ---- minimal structural types for the untrusted bundle's objects ----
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

const NAME = 38; // ParseNodeType.Name in pyright 1.1.415
const ALIAS = 8; // DeclarationType.Alias in pyright 1.1.415

const result: Record<string, unknown> = { shimTrapped: trapped, hostAccess, hostCount };
const t0 = performance.now();
const ms = () => Math.round((performance.now() - t0) * 10) / 10;
const phases: Record<string, number> = {};
const errors: string[] = [];
try {
  vm.runInContext(fs.readFileSync(`${work}/typeshed-stdlib.js`, "utf8"), context, { filename: "typeshed-stdlib.js" });
  phases.loadStdlibMs = ms();
  vm.runInContext(fs.readFileSync(`${work}/codebaxEngine.js`, "utf8"), context, { filename: "codebaxEngine.js" });
  phases.loadEngineMs = ms();
  bundleLoaded = true;
  const stdlibObj = (sandbox.codebaxTypeshedStdlib ?? undefined) as Record<string, string> | undefined;
  const lib = sandbox.codebaxEngine as { createCodebaxEngine?: (i: unknown) => Engine } | undefined;
  result.globals = { codebaxTypeshedStdlib: typeof stdlibObj, codebaxEngine: lib ? Object.keys(lib) : null };
  if (!stdlibObj || !lib?.createCodebaxEngine) throw new Error("bundle did not define the expected globals");
  result.stdlibFiles = Object.keys(stdlibObj).length;
  const repo = new Map(Object.entries(snapshot.repo));
  const engine = lib.createCodebaxEngine({ repo, stdlib: new Map(Object.entries(stdlibObj)) });
  phases.createEngineMs = ms();
  const program = engine.program;

  // Instrument the engine's own file system (the exact object the import resolver and the checker call).
  const fsys = program.fileSystem;
  const outside: string[] = [];
  const inside = { repo: 0, stdlib: 0 };
  for (const name of ["existsSync", "readFileSync", "statSync", "readdirSync"] as const) {
    const orig = fsys[name].bind(fsys) as (u: UriLike, ...r: unknown[]) => unknown;
    (fsys as unknown as Record<string, unknown>)[name] = (u: UriLike, ...r: unknown[]) => {
      const p = u.getPath();
      if (p === "/repo" || p.startsWith("/repo/")) inside.repo++;
      else if (p === "/typeshed" || p.startsWith("/typeshed/")) inside.stdlib++;
      else if (p !== "/") outside.push(`${name} ${p}`);
      return orig(u, ...r);
    };
  }

  const results = engine.analyze();
  phases.analyzeDoneMs = ms();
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

  // ---- definitions through the exposed Program (the overlay exports no definition API) ----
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
  // Same word-boundary rule as tools/scorer/score.py resolve() (ASCII fixture: code point and UTF-16 columns coincide).
  const columnOf = (loc: Loc): number => {
    const text = (snapshot.repo[loc.file] ?? "").split("\n")[loc.line - 1] ?? "";
    const re = new RegExp(`(?<![\\w$])${loc.token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`, "g");
    const hit = [...text.matchAll(re)][loc.nth];
    if (!hit) throw new Error(`label does not resolve: ${JSON.stringify(loc)}`);
    return hit.index;
  };

  const answers: Record<string, unknown> = {};
  let firstResultMs: number | null = null;
  let withTarget = 0;
  let outsideSnapshot = 0;
  const failures: string[] = [];
  for (const q of snapshot.queries) {
    const col = columnOf(q.at);
    const off = offsetOf(q.at.file, q.at.line, col);
    const node = nameNodes(q.at.file).find((n) => n.start <= off && off < n.start + n.length);
    const key = `${q.at.file}:${q.at.line}:${col}`;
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

  // ---- negative tests through the bundled engine's own file system ----
  result.outsideRootsDuringAnalysisAndDefinitions = outside.length;
  const root = program.configOptions.projectRoot;
  const probe = (p: string): UriLike => root.resolvePaths(p);
  const negative: Record<string, unknown> = {};
  const outsidePaths = [
    "/etc/passwd",
    "/repo/../etc/passwd",
    "/typeshed/stdlib/../../etc/passwd",
    "/typeshed/third-party",
    "/tmp",
    "/home/user/.ssh/id_rsa",
  ];
  for (const p of outsidePaths) {
    const u = probe(p);
    const r: Record<string, unknown> = { resolvedTo: u.getPath() };
    r.exists = fsys.existsSync(u);
    for (const m of ["readFileSync", "statSync"] as const) {
      try {
        fsys[m](u);
        r[m] = "returned";
      } catch (e) {
        r[m] = `threw: ${(e as Error).message}`;
      }
    }
    try {
      r.readdirSync = JSON.stringify(fsys.readdirSync(u));
    } catch (e) {
      r.readdirSync = `threw: ${(e as Error).message}`;
    }
    negative[p] = r;
  }
  const inRepo = probe("/repo/py/app.py");
  const writes: Record<string, string> = {};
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
    } catch (e) {
      writes[name] = `threw: ${(e as Error).message}`;
    }
  }
  negative.writes = writes;
  negative.positiveControls = {
    "exists /repo/py/app.py": fsys.existsSync(inRepo),
    "exists /typeshed/stdlib/builtins.pyi": fsys.existsSync(probe("/typeshed/stdlib/builtins.pyi")),
  };
  result.negative = negative;
  result.virtualFsAccess = { inside, outsideRootsIncludingNegativeProbes: outside };
} catch (e) {
  errors.push((e as Error).stack ?? String(e));
}
result.phases = phases;
result.errors = errors;
result.consoleLines = consoleLines;
result.maxRssKiB = process.resourceUsage().maxRSS;
result.rssBytesAtEnd = process.memoryUsage().rss;
result.node = process.version;
result.permissionModel = (process as unknown as { permission?: { has(s: string, r?: string): boolean } }).permission
  ? {
      fsWrite: (process as unknown as { permission: { has(s: string, r?: string): boolean } }).permission.has(
        "fs.write",
      ),
      childProcess: (process as unknown as { permission: { has(s: string): boolean } }).permission.has("child"),
      worker: (process as unknown as { permission: { has(s: string): boolean } }).permission.has("worker"),
    }
  : "permission model not active";
bundleLoaded = false;
fs.writeFileSync(`${work}/child-result.json`, `${JSON.stringify(result, null, 2)}\n`);
// The bundle may have left timers behind; the result is written, so end deterministically.
process.exit(errors.length === 0 ? 0 : 1);
