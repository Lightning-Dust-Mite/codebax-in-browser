import { isReliable, type ProcOutcome, type Sample } from "./sampler.js";

export const SCHEMA_VERSION = 1;

export type Mode = "control" | "control_keepalive" | "normal" | "keepalive" | "close_during" | "cancel";
export const MODES: readonly Mode[] = ["control", "control_keepalive", "normal", "keepalive", "close_during", "cancel"];

export interface Provenance {
  readonly harness: string;
  readonly gitCommit: string;
  readonly chromeVersion: string;
  readonly pyrightBuild: string;
  readonly nodeVersion: string;
  readonly host: {
    readonly arch: string;
    readonly cpu: string;
    readonly cores: number;
    readonly memGb: number;
    readonly os: string;
  };
}

export interface MeasurementV1 {
  readonly schemaVersion: 1;
  readonly mode: Mode;
  readonly cycles: number;
  readonly headed: boolean;
  readonly provenance: Provenance;
  /** `complete` only when the collector saw `finished`; otherwise the data is partial and says why. */
  readonly outcome: "complete" | "timeout" | "error";
  readonly error?: string;
  readonly settle: { readonly settled: boolean; readonly unreliableSamples: number };
  readonly events: ReadonlyArray<{
    readonly tMs: number;
    readonly name: string;
    readonly cycle: number;
    readonly params: Readonly<Record<string, string>>;
  }>;
  readonly samples: readonly Sample[];
  /** Cleanup problems that happened after measuring (never silently dropped). */
  readonly cleanupFailures: ReadonlyArray<{ readonly label: string; readonly message: string }>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function validProc(p: unknown): p is ProcOutcome {
  if (!isObj(p) || !isNum(p["pid"]) || typeof p["kind"] !== "string") return false;
  switch (p["status"]) {
    case "ok":
      return isNum(p["mb"]);
    case "exited":
      return true;
    case "failed":
      return typeof p["reason"] === "string";
    default:
      return false;
  }
}

/** Problems of one sample of a measurement file (`maxCycle`: the largest cycle number the file allows, when known). */
export function sampleProblems(s: unknown, i: number, maxCycle: number | undefined): string[] {
  const errors: string[] = [];
  if (
    !isObj(s) ||
    typeof s["name"] !== "string" ||
    !isNum(s["cycle"]) ||
    !isNum(s["tStartMs"]) ||
    !isNum(s["durMs"]) ||
    !isNum(s["mb"])
  )
    return [`samples[${i}] malformed`];
  if (maxCycle !== undefined && (s["cycle"] < 0 || s["cycle"] > maxCycle))
    errors.push(`samples[${i}].cycle out of range`);
  const procs = s["procs"];
  if (!Array.isArray(procs) || !procs.every(validProc)) return [...errors, `samples[${i}].procs malformed`];
  const count = (st: string) => procs.filter((p: ProcOutcome) => p.status === st).length;
  if (s["failedCount"] !== count("failed")) errors.push(`samples[${i}].failedCount does not match procs`);
  if (s["exitedCount"] !== count("exited")) errors.push(`samples[${i}].exitedCount does not match procs`);
  if (s["okCount"] !== count("ok")) errors.push(`samples[${i}].okCount does not match procs`);
  const sum = Math.round(procs.reduce((a: number, p: ProcOutcome) => a + (p.status === "ok" ? p.mb : 0), 0) * 10) / 10;
  if (Math.abs(sum - (s["mb"] as number)) > 0.11)
    errors.push(`samples[${i}].mb does not equal the sum of ok processes`);
  if (new Set(procs.map((p: ProcOutcome) => p.pid)).size !== procs.length)
    errors.push(`samples[${i}] has duplicate pids`);
  return errors;
}

/** Runtime validation of an untrusted measurement file. Returns the problems found (empty = valid). */
export function validateMeasurement(input: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(input)) return ["not an object"];
  if (input["schemaVersion"] !== SCHEMA_VERSION) errors.push(`schemaVersion must be ${SCHEMA_VERSION}`);
  if (!MODES.includes(input["mode"] as Mode)) errors.push("unknown mode");
  const cycles = input["cycles"];
  if (typeof cycles !== "number" || !Number.isInteger(cycles) || cycles < 1)
    errors.push("cycles must be an integer >= 1");
  if (typeof input["headed"] !== "boolean") errors.push("headed must be boolean");
  const outcome = input["outcome"];
  if (outcome !== "complete" && outcome !== "timeout" && outcome !== "error") errors.push("unknown outcome");
  if (outcome === "error" && typeof input["error"] !== "string") errors.push("outcome error requires an error message");
  const prov = input["provenance"];
  if (!isObj(prov)) errors.push("provenance missing");
  else
    for (const k of ["harness", "gitCommit", "chromeVersion", "pyrightBuild", "nodeVersion"])
      if (typeof prov[k] !== "string") errors.push(`provenance.${k} must be a string`);
  const settle = input["settle"];
  if (!isObj(settle) || typeof settle["settled"] !== "boolean" || !isNum(settle["unreliableSamples"]))
    errors.push("settle malformed");
  if (!Array.isArray(input["cleanupFailures"])) errors.push("cleanupFailures must be an array");
  const events = input["events"];
  if (!Array.isArray(events)) errors.push("events must be an array");
  else {
    events.forEach((e: unknown, i) => {
      if (!isObj(e) || !isNum(e["tMs"]) || typeof e["name"] !== "string" || !isNum(e["cycle"]) || !isObj(e["params"]))
        errors.push(`events[${i}] malformed`);
    });
    if (outcome === "complete" && !events.some((e: unknown) => isObj(e) && e["name"] === "finished"))
      errors.push("outcome complete requires a finished event");
  }
  const samples = input["samples"];
  if (!Array.isArray(samples)) errors.push("samples must be an array");
  else
    samples.forEach((s: unknown, i) => {
      errors.push(...sampleProblems(s, i, typeof cycles === "number" ? cycles : undefined));
    });
  return errors;
}

/** Samples that cannot be trusted as totals because at least one live process could not be measured. */
export function unreliableSamples(m: Pick<MeasurementV1, "samples">): Sample[] {
  return m.samples.filter((s) => !isReliable(s));
}
