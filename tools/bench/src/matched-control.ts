import type { Sample } from "./sampler.js";
import type { MeasurementV1 } from "./schema.js";

/** Sample offsets after the close marker, as named by the probe. */
export const OFFSETS = ["post_+0s", "post_+10s", "post_+20s", "post_+30s", "post_+45s"] as const;
const RELEASE_OFFSET = "post_+30s";
/** Incremental bound over the matched control, in MB (ADR-0002 amendment 2026-12-09). */
export const INCREMENTAL_BOUND_MB = 10;

export type ExtReading =
  | { readonly state: "alive"; readonly mb: number }
  /** No extension process present, or every one had exited: a legitimate absence. */
  | { readonly state: "exited" }
  /** An extension process was alive but could not be measured: never read as 0. */
  | { readonly state: "unmeasured" };

/** Extension-process (`renderer+ext`) footprint of one sample, keeping exited and unmeasured distinct. */
export function extReading(s: Sample): ExtReading {
  const ext = s.procs.filter((p) => p.kind === "renderer+ext");
  if (ext.some((p) => p.status === "failed")) return { state: "unmeasured" };
  const ok = ext.flatMap((p) => (p.status === "ok" ? [p.mb] : []));
  return ok.length === 0 ? { state: "exited" } : { state: "alive", mb: ok.reduce((x, y) => x + y, 0) };
}

export type Cell =
  | {
      readonly status: "measured";
      readonly testMb: number;
      readonly controlMb: number;
      readonly incrementalMb: number;
      readonly testExited: boolean;
    }
  | { readonly status: "NOT_VERIFIED"; readonly reason: string };

export interface MatchedReport {
  /** Reasons the pair cannot be compared at all; when non-empty `verdict` is NOT_VERIFIED. */
  readonly invalid: readonly string[];
  readonly cells: ReadonlyMap<number, ReadonlyMap<string, Cell>>;
  readonly released: number;
  readonly notVerified: number;
  readonly cycles: number;
  readonly required: number;
  readonly verdict: "PASS" | "FAIL" | "NOT_VERIFIED";
}

const byCycle = (m: MeasurementV1): Map<number, Map<string, Sample>> => {
  const out = new Map<number, Map<string, Sample>>();
  for (const s of m.samples) {
    if (s.cycle < 1) continue;
    const row = out.get(s.cycle) ?? new Map<string, Sample>();
    row.set(s.name, s);
    out.set(s.cycle, row);
  }
  return out;
};

/**
 * Compares a test run with a lifecycle-matched alive control (mode `control_keepalive`): incremental = test ext footprint minus
 * the control's at the same cycle and offset. A control with no live extension process at an offset gives NOT_VERIFIED, never 0.
 * A test process that exited counts as 0 (existing V2 rule). Released = incremental <= bound at +30 s; required = ceil(0.9 * cycles).
 */
export function compareToMatchedControl(
  test: MeasurementV1,
  control: MeasurementV1,
  boundMb: number = INCREMENTAL_BOUND_MB,
): MatchedReport {
  const invalid: string[] = [];
  if (control.mode !== "control_keepalive") invalid.push(`control mode is ${control.mode}, not control_keepalive`);
  if (test.mode === "control" || test.mode === "control_keepalive") invalid.push(`test mode ${test.mode} is a control`);
  for (const [label, m] of [
    ["test", test],
    ["control", control],
  ] as const)
    if (m.outcome !== "complete") invalid.push(`${label} outcome is ${m.outcome}`);
  if (test.cycles !== control.cycles) invalid.push(`cycle counts differ: ${test.cycles} vs ${control.cycles}`);
  for (const [label, m] of [
    ["test", test],
    ["control", control],
  ] as const)
    if (!m.settle.settled || m.settle.unreliableSamples > 0)
      invalid.push(`${label} run not settled or has unreliable samples`);
  if (test.headed !== control.headed) invalid.push("headed differs");
  if (test.provenance.chromeVersion !== control.provenance.chromeVersion) invalid.push("chrome versions differ");
  const t = byCycle(test);
  const c = byCycle(control);
  const cells = new Map<number, Map<string, Cell>>();
  let released = 0;
  let notVerified = 0;
  for (const cycle of [...t.keys()].sort((a, b) => a - b)) {
    const row = new Map<string, Cell>();
    for (const off of OFFSETS) {
      const ts = t.get(cycle)?.get(off);
      const cs = c.get(cycle)?.get(off);
      const cr = cs === undefined ? undefined : extReading(cs);
      const tr = ts === undefined ? undefined : extReading(ts);
      if (tr === undefined) row.set(off, { status: "NOT_VERIFIED", reason: "no test sample" });
      else if (tr.state === "unmeasured")
        row.set(off, { status: "NOT_VERIFIED", reason: "test extension process alive but not measured" });
      else if (cr?.state !== "alive")
        row.set(off, { status: "NOT_VERIFIED", reason: "control extension process not alive or not measured" });
      else {
        const tm = tr.state === "alive" ? tr.mb : 0;
        row.set(off, {
          status: "measured",
          testMb: tm,
          controlMb: cr.mb,
          incrementalMb: tm - cr.mb,
          testExited: tr.state === "exited",
        });
      }
    }
    cells.set(cycle, row);
    const cell = row.get(RELEASE_OFFSET);
    if (cell?.status === "measured" && cell.incrementalMb <= boundMb) released += 1;
    else if (cell?.status !== "measured") notVerified += 1;
  }
  const cycles = cells.size;
  const required = Math.ceil(0.9 * cycles);
  const verdict =
    invalid.length > 0 || cycles === 0
      ? "NOT_VERIFIED"
      : released >= required
        ? "PASS"
        : released + notVerified >= required
          ? "NOT_VERIFIED"
          : "FAIL";
  return { invalid, cells, released, notVerified, cycles, required, verdict };
}
