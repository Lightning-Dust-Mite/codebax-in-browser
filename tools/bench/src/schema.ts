import type { ProcOutcome, Sample } from "./sampler.js";

export const SCHEMA_VERSION = 1;

export type Mode = "control" | "normal" | "keepalive" | "close_during" | "cancel";
export const MODES: readonly Mode[] = ["control", "normal", "keepalive", "close_during", "cancel"];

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

/** Runtime validation of an untrusted measurement file. Returns the problems found (empty = valid). */
export function validateMeasurement(input: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(input)) return ["not an object"];
  if (input["schemaVersion"] !== SCHEMA_VERSION) errors.push(`schemaVersion must be ${SCHEMA_VERSION}`);
  if (!MODES.includes(input["mode"] as Mode)) errors.push("unknown mode");
  if (!isNum(input["cycles"]) || input["cycles"] < 1) errors.push("cycles must be >= 1");
  if (typeof input["headed"] !== "boolean") errors.push("headed must be boolean");
  if (input["outcome"] !== "complete" && input["outcome"] !== "timeout" && input["outcome"] !== "error")
    errors.push("unknown outcome");
  if (!isObj(input["provenance"])) errors.push("provenance missing");
  const samples = input["samples"];
  if (!Array.isArray(samples)) errors.push("samples must be an array");
  else {
    samples.forEach((s: unknown, i) => {
      if (
        !isObj(s) ||
        typeof s["name"] !== "string" ||
        !isNum(s["cycle"]) ||
        !isNum(s["tStartMs"]) ||
        !isNum(s["mb"])
      ) {
        errors.push(`samples[${i}] malformed`);
        return;
      }
      const procs = s["procs"];
      if (!Array.isArray(procs) || !procs.every(validProc)) errors.push(`samples[${i}].procs malformed`);
      else {
        const failed = procs.filter((p: ProcOutcome) => p.status === "failed").length;
        if (s["failedCount"] !== failed) errors.push(`samples[${i}].failedCount does not match procs`);
      }
    });
  }
  if (!Array.isArray(input["events"])) errors.push("events must be an array");
  return errors;
}

/** Samples that cannot be trusted as totals because at least one live process could not be measured. */
export function unreliableSamples(m: Pick<MeasurementV1, "samples">): Sample[] {
  return m.samples.filter((s) => s.failedCount > 0);
}
