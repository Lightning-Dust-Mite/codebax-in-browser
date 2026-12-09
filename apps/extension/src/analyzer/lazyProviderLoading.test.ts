// Lazy analyzer loading with negative controls (CIB-121, ADR-0018 gap G5, ADR-0010 decisions 2 and 7). Every "not loaded" claim below is
// paired with a control that makes the SAME spy fire when the other language is requested, so a spy that is wired to nothing cannot
// pass. No network, no real compiler, no real engine: loaders are injected spies. Whole-bundle behaviour (the real compiler, the real
// Pyright engine files) is measured separately (scripts/analyzerLoadCost.ts, docs/engineering/ANALYZER-LOAD-COST.md).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { FROM_SW, fakePort, key, RUNTIME_ID, SW_URL } from "../../tests/support/analyzerPort";
import { createPyAnalyzer } from "../indexer/py/driver";
import { PY_ENGINE_URLS } from "../indexer/py/pyWorkerFiles";
import { type PyWorkerGlobals, startPyWorker } from "../indexer/py/workerEntry";
import type { WorkerLike } from "../indexer/py/workerRunner";
import type { AnalyzeVerdict } from "../indexer/ts/analyzerHost";
import { startOffscreenHandler } from "../indexer/ts/offscreenHandler";
import { CHANNEL, PROTOCOL_VERSION } from "./protocol";

const enc = new TextEncoder();
const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extRoot = path.resolve(srcRoot, "..");

function analyzeMsg(id: string, language: string, files: Record<string, string>): unknown {
  return {
    channel: CHANNEL,
    v: PROTOCOL_VERSION,
    type: "analyze",
    id,
    key: key(),
    language,
    files: { kind: "bytes", entries: Object.entries(files).map(([p, t]) => ({ path: p, bytes: enc.encode(t) })) },
    inputComplete: true,
  };
}

/** A handler wired to spies only: nothing real can be loaded. */
function spied() {
  const port = fakePort();
  const queue: (() => void)[] = [];
  const getLibFiles = vi.fn(() => new Map<string, string>());
  const tsAnalyze = vi.fn((): AnalyzeVerdict => ({ status: "unavailable", reason: "analyzer-error" }));
  const pyAnalyze = vi.fn(() => Promise.resolve({ status: "unavailable", reason: "analyzer-error" } as const));
  const pyCancel = vi.fn(() => false);
  startOffscreenHandler({
    port,
    runtimeId: RUNTIME_ID,
    swUrl: SW_URL,
    getLibFiles,
    resolveRef: () => null,
    analyze: tsAnalyze,
    python: { analyze: pyAnalyze, cancel: pyCancel },
    schedule: (fn) => void queue.push(fn),
  });
  const send = async (id: string, language: string, files: Record<string, string>): Promise<void> => {
    port.deliver(analyzeMsg(id, language, files), FROM_SW);
    for (const fn of queue.splice(0)) fn();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { port, send, getLibFiles, tsAnalyze, pyAnalyze };
}

describe("offscreen handler: a provider's loader is touched only for its own language", () => {
  it("TypeScript request: reads the compiler libs and runs the TS analyzer, never the Python analyzer", async () => {
    const h = spied();
    await h.send("req-00000001", "typescript", { "src/a.ts": "export const x = 1;\n" });
    expect(h.getLibFiles).toHaveBeenCalledTimes(1);
    expect(h.tsAnalyze).toHaveBeenCalledTimes(1);
    expect(h.pyAnalyze).not.toHaveBeenCalled();
  });

  it("Python request: runs the Python analyzer, never reads the TypeScript libs nor runs the TS analyzer", async () => {
    const h = spied();
    await h.send("req-00000002", "python", { "a.py": "x = 1\n" });
    expect(h.pyAnalyze).toHaveBeenCalledTimes(1);
    expect(h.getLibFiles).not.toHaveBeenCalled();
    expect(h.tsAnalyze).not.toHaveBeenCalled();
  });

  it("a Python-only session then a TypeScript request: the TS loader fires only at the TS request (control)", async () => {
    const h = spied();
    await h.send("req-00000003", "python", { "a.py": "x = 1\n" });
    expect(h.getLibFiles).not.toHaveBeenCalled();
    await h.send("req-00000004", "typescript", { "src/a.ts": "export const x = 1;\n" });
    expect(h.getLibFiles).toHaveBeenCalledTimes(1);
    expect(h.pyAnalyze).toHaveBeenCalledTimes(1);
  });
});

describe("Python driver: no worker (so no engine, no typeshed) until a Python job is requested", () => {
  const fakeWorker = (): WorkerLike & { posted: unknown[] } => ({
    posted: [],
    postMessage(m) {
      this.posted.push(m);
    },
    terminate: () => undefined,
    onmessage: null,
    onerror: null,
    onmessageerror: null,
  });

  it("creating the analyzer and answering a TypeScript request constructs no worker; the first Python job constructs one (control)", async () => {
    const made: WorkerLike[] = [];
    const createWorker = vi.fn(() => {
      const w = fakeWorker();
      made.push(w);
      return w;
    });
    const python = createPyAnalyzer({ createWorker, timeoutMs: 1000 });
    const port = fakePort();
    const queue: (() => void)[] = [];
    startOffscreenHandler({
      port,
      runtimeId: RUNTIME_ID,
      swUrl: SW_URL,
      getLibFiles: () => new Map(),
      resolveRef: () => null,
      analyze: () => ({ status: "unavailable", reason: "analyzer-error" }),
      python,
      schedule: (fn) => void queue.push(fn),
    });
    port.deliver(analyzeMsg("req-00000010", "typescript", { "src/a.ts": "export const x = 1;\n" }), FROM_SW);
    for (const fn of queue.splice(0)) fn();
    await Promise.resolve();
    expect(createWorker).not.toHaveBeenCalled();

    port.deliver(analyzeMsg("req-00000011", "python", { "a.py": "x = 1\n" }), FROM_SW);
    for (const fn of queue.splice(0)) fn();
    await vi.waitFor(() => expect(createWorker).toHaveBeenCalledTimes(1));
    expect(made[0]?.postMessage).toBeDefined();
    python.dispose();
  });

  it("a snapshot with no Python file never spawns a worker even for a python request", async () => {
    const createWorker = vi.fn(fakeWorker);
    const python = createPyAnalyzer({ createWorker, timeoutMs: 1000 });
    const verdict = await python.analyze("req-00000012", {
      files: new Map([["src/a.ts", enc.encode("export const x = 1;\n")]]),
      inputComplete: true,
    });
    expect(verdict).toEqual({ status: "unavailable", reason: "files-unavailable" });
    expect(createWorker).not.toHaveBeenCalled();
  });
});

describe("Python worker entry: the engine and typeshed are fetched only on the first request", () => {
  const goodGlobals = (): PyWorkerGlobals => ({
    engine: { createCodebaxEngine: () => ({}) },
    stdlib: { VERSIONS: "" },
  });

  it("starting the worker runs no loader; the first message runs it exactly once; later messages do not re-run it", () => {
    const scope = { onmessage: null as ((e: { data: unknown }) => void) | null, postMessage: vi.fn() };
    const load = vi.fn(goodGlobals);
    startPyWorker(scope, load);
    expect(load).not.toHaveBeenCalled();
    expect(scope.onmessage).not.toBeNull();
    // A malformed request still triggers the load (control that the spy is wired), then is rejected by the strict parser.
    expect(() => scope.onmessage?.({ data: { bad: true } })).toThrow();
    expect(load).toHaveBeenCalledTimes(1);
    expect(() => scope.onmessage?.({ data: { bad: true } })).toThrow();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("the engine URLs are named only by entrypoints/pyWorker.ts among shipped source (no other module can fetch them)", () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx|js|mjs|html)$/.test(e.name) && !/\.test\./.test(e.name)) {
          const text = fs.readFileSync(p, "utf8");
          if (PY_ENGINE_URLS.some((u) => text.includes(u))) hits.push(path.relative(extRoot, p));
        }
      }
    };
    walk(path.join(extRoot, "entrypoints"));
    walk(srcRoot);
    // pyWorkerFiles.ts defines the constants (comments name them); the only code that loads them is the worker entrypoint.
    expect(hits.sort()).toEqual(["entrypoints/pyWorker.ts", "src/indexer/py/pyWorkerFiles.ts"]);
  });
});

describe("module graph: a provider's package is not in the other provider's import closure", () => {
  const IMPORT =
    /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  function resolve(from: string, spec: string): string | null {
    const base = path.resolve(path.dirname(from), spec);
    for (const c of [base, `${base}.ts`, path.join(base, "index.ts")])
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    return null;
  }
  /** Relative-import closure (value and type imports alike: a conservative over-approximation) plus bare specifiers seen. */
  function closure(entry: string): { files: Set<string>; bare: Set<string> } {
    const files = new Set<string>();
    const bare = new Set<string>();
    const todo = [entry];
    while (todo.length > 0) {
      const f = todo.pop() as string;
      if (files.has(f)) continue;
      files.add(f);
      for (const m of fs.readFileSync(f, "utf8").matchAll(IMPORT)) {
        const spec = (m[1] ?? m[2] ?? m[3]) as string;
        if (spec.startsWith(".")) {
          const r = resolve(f, spec);
          if (r !== null) todo.push(r);
        } else bare.add(spec);
      }
    }
    return { files, bare };
  }
  const rel = (c: { files: Set<string> }): string[] => [...c.files].map((f) => path.relative(extRoot, f)).sort();
  const inDir = (c: { files: Set<string> }, dir: string): string[] =>
    rel(c).filter((f) => f.startsWith(`src/indexer/${dir}/`));

  it("closure walker finds a seeded edge (control for every assertion below)", () => {
    const c = closure(path.join(srcRoot, "indexer/ts/offscreenHandler.ts"));
    expect(inDir(c, "ts").length).toBeGreaterThan(3);
    expect(inDir(c, "py")).toContain("src/indexer/py/wirePyVerdict.ts");
    expect(c.bare.has("typescript")).toBe(true);
  });

  it("the Python driver closure holds no TypeScript indexer module and does not import the compiler", () => {
    const c = closure(path.join(srcRoot, "indexer/py/driver.ts"));
    expect(inDir(c, "ts")).toEqual([]);
    expect(c.bare.has("typescript")).toBe(false);
  });

  it("the Python worker entry closure holds no TypeScript indexer module, no compiler, no lib blob", () => {
    const c = closure(path.join(extRoot, "entrypoints/pyWorker.ts"));
    expect(inDir(c, "ts")).toEqual([]);
    expect(c.bare.has("typescript")).toBe(false);
  });

  it("the TypeScript analyzer host closure holds no Python module", () => {
    const c = closure(path.join(srcRoot, "indexer/ts/analyzerHost.ts"));
    expect(inDir(c, "py")).toEqual([]);
  });

  it("the offscreen handler reaches only the Python wire and port-type modules, never the driver, runner, worker entry or engine adapter", () => {
    const c = closure(path.join(srcRoot, "indexer/ts/offscreenHandler.ts"));
    expect(inDir(c, "py")).toEqual(["src/indexer/py/port.ts", "src/indexer/py/wirePyVerdict.ts"]);
  });
});
