import fs from "node:fs";
import path from "node:path";
import {
  analyzeGrowth,
  type ChunkedPlan,
  type ChunkedState,
  chunkFile,
  chunkProblems,
  type Identity,
  isComplete,
  newState,
  nextChunk,
  parseState,
  samePlan,
} from "./chunked.js";
import { type MeasurementV1, MODES, type Mode, validateMeasurement } from "./schema.js";

function parse(argv: readonly string[], env: Readonly<Record<string, string | undefined>>) {
  const value = (f: string): string | undefined => {
    const i = argv.indexOf(f);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${f} needs a value`);
    return v;
  };
  const need = (f: string): string => {
    const v = value(f);
    if (v === undefined) throw new Error(`missing ${f}`);
    return v;
  };
  const int = (f: string, d: number): number => {
    const n = Number(value(f) ?? d);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${f} must be a positive integer`);
    return n;
  };
  const mode = value("--mode") ?? "keepalive";
  if (!(MODES as readonly string[]).includes(mode)) throw new Error(`unknown --mode ${mode}`);
  const chrome = value("--chrome") ?? env["CHROME_PATH"];
  if (chrome === undefined || chrome === "") throw new Error("missing --chrome or CHROME_PATH");
  const plan: ChunkedPlan = {
    total: int("--total", 100),
    chunkSize: int("--chunk-size", 10),
    mode: mode as Mode,
    headed: argv.includes("--headed"),
  };
  return { dir: need("--dir"), chrome, pyright: need("--pyright"), plan, maxChunks: int("--max-chunks", 1) };
}

const readJson = (f: string): unknown => JSON.parse(fs.readFileSync(f, "utf8"));

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function load(dir: string, plan: ChunkedPlan): ChunkedState {
  const f = path.join(dir, "state.json");
  if (!fs.existsSync(f)) return newState(plan);
  const s = parseState(readJson(f));
  if (!samePlan(s.plan, plan)) throw new Error("state.json plan differs from the arguments; use a new --dir");
  return s;
}

/** Reads and validates a chunk file; returns the measurement or the reasons it cannot be used. */
function readChunk(
  file: string,
  plan: ChunkedPlan,
  cycles: number,
  expected?: Identity,
): { m: MeasurementV1 } | { problems: string[] } {
  if (!fs.existsSync(file)) return { problems: ["missing"] };
  let raw: unknown;
  try {
    raw = readJson(file);
  } catch (e) {
    return { problems: [`unreadable: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const bad = validateMeasurement(raw);
  if (bad.length > 0) return { problems: bad };
  const m = raw as MeasurementV1;
  const problems = chunkProblems(m, plan, cycles, expected);
  return problems.length > 0 ? { problems } : { m };
}

function writeGrowth(dir: string, state: ChunkedState): void {
  const ms: MeasurementV1[] = [];
  state.chunks.forEach((c, i) => {
    const cycles = Math.min(state.plan.chunkSize, state.plan.total - i * state.plan.chunkSize);
    const r = readChunk(path.join(dir, c.file), state.plan, cycles);
    if ("m" in r) ms.push(r.m);
  });
  writeAtomic(path.join(dir, "growth.json"), `${JSON.stringify(analyzeGrowth(state.plan, ms), null, 1)}\n`);
}

/** Runs one chunk; returns the exit status of the measurement process (0 = success). Injected so the logic is testable. */
export type ChunkRunner = (args: readonly string[]) => number | null;

export function runChunked(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  run: ChunkRunner,
): number {
  const a = parse(argv, env);
  fs.mkdirSync(a.dir, { recursive: true });
  // One invocation at a time per state directory. A crash can leave a stale run.lock; delete it by hand after checking no run is active.
  const lock = path.join(a.dir, "run.lock");
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
  } catch {
    throw new Error(`${lock} exists: another run-chunked is active or crashed; remove it only when none is running`);
  }
  try {
    return runLocked(a, run);
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

function runLocked(a: ReturnType<typeof parse>, run: ChunkRunner): number {
  let state = load(a.dir, a.plan);
  let ran = 0;
  for (let next = nextChunk(state); next !== null && ran < a.maxChunks; next = nextChunk(state)) {
    const file = chunkFile(next.index);
    const out = path.join(a.dir, file);
    const first = state.chunks[0];
    let accepted = readChunk(out, a.plan, next.cycles, first);
    if (!("m" in accepted)) {
      if (fs.existsSync(out)) fs.renameSync(out, `${out}.rejected-${Date.now()}`); // keep the evidence, never overwrite it
      const args = [
        "--chrome",
        a.chrome,
        "--pyright",
        a.pyright,
        "--mode",
        a.plan.mode,
        "--cycles",
        String(next.cycles),
        "--out",
        out,
      ];
      if (a.plan.headed) args.push("--headed");
      console.error(`chunk ${next.index}: running ${next.cycles} cycles`);
      const status = run(args);
      accepted = readChunk(out, a.plan, next.cycles, first);
      if (status !== 0 || !("m" in accepted)) {
        console.error(
          `chunk ${next.index} failed: exit ${String(status)}; ${"problems" in accepted ? accepted.problems.join("; ") : ""}`,
        );
        return 1;
      }
      ran += 1;
    } else console.error(`chunk ${next.index}: adopted existing valid file`);
    state = {
      ...state,
      chunks: [
        ...state.chunks,
        {
          index: next.index,
          cycles: next.cycles,
          file,
          chromeVersion: accepted.m.provenance.chromeVersion,
          gitCommit: accepted.m.provenance.gitCommit,
          pyrightBuild: accepted.m.provenance.pyrightBuild,
        },
      ],
    };
    writeAtomic(path.join(a.dir, "state.json"), `${JSON.stringify(state, null, 1)}\n`);
  }
  writeGrowth(a.dir, state);
  console.error(
    isComplete(state)
      ? "all chunks done; see growth.json"
      : `${state.plan.total - state.chunks.reduce((n, c) => n + c.cycles, 0)} cycles left`,
  );
  return 0;
}
