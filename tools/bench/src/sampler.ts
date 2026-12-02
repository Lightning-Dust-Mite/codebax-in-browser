import { classify, descendants, parseFootprint, parsePs } from "./proc.js";

/** Side-effecting operations, injected so the sampler is testable without a real browser. */
export interface Runner {
  /** Output of `ps -axo pid=,ppid=,command=`. */
  ps(): string;
  /** Output of `footprint -p <pid>`; throws when the command fails. */
  footprint(pid: number): string;
  /** True when the process still exists. */
  alive(pid: number): boolean;
  /** Milliseconds since an arbitrary monotonic origin. */
  now(): number;
}

export type ProcOutcome =
  | { readonly pid: number; readonly kind: string; readonly status: "ok"; readonly mb: number }
  /** The process was gone by the time it was measured: a legitimate absence, NOT a zero reading. */
  | { readonly pid: number; readonly kind: string; readonly status: "exited" }
  /** The process was alive but could not be measured: the sample is unreliable and must not be read as zero. */
  | { readonly pid: number; readonly kind: string; readonly status: "failed"; readonly reason: string };

export interface Sample {
  readonly name: string;
  readonly cycle: number;
  /** Start of sampling, ms since the run's origin. */
  readonly tStartMs: number;
  readonly durMs: number;
  /** Sum over processes measured OK. Only meaningful when `failed === 0`. */
  readonly mb: number;
  readonly okCount: number;
  readonly exitedCount: number;
  readonly failedCount: number;
  readonly procs: readonly ProcOutcome[];
}

/** A total is only meaningful when every live process was measured and at least one process was measured at all. */
export function isReliable(s: Pick<Sample, "failedCount" | "okCount">): boolean {
  return s.failedCount === 0 && s.okCount > 0;
}

export function takeSample(runner: Runner, rootPid: number, name: string, cycle: number, originMs: number): Sample {
  const start = runner.now();
  const procs: ProcOutcome[] = [];
  for (const row of descendants(rootPid, parsePs(runner.ps()))) {
    const kind = classify(row.command, row.pid === rootPid);
    try {
      const mb = parseFootprint(runner.footprint(row.pid));
      if (mb === null) {
        // Output without a Footprint line: a process that exited mid-command is "exited", anything else is a real failure.
        if (!runner.alive(row.pid)) procs.push({ pid: row.pid, kind, status: "exited" });
        else procs.push({ pid: row.pid, kind, status: "failed", reason: "unparseable footprint output" });
      } else procs.push({ pid: row.pid, kind, status: "ok", mb: Math.round(mb * 10) / 10 });
    } catch (e) {
      if (!runner.alive(row.pid)) procs.push({ pid: row.pid, kind, status: "exited" });
      else procs.push({ pid: row.pid, kind, status: "failed", reason: e instanceof Error ? e.message : String(e) });
    }
  }
  const end = runner.now();
  const ok = procs.filter((p) => p.status === "ok");
  return {
    name,
    cycle,
    tStartMs: start - originMs,
    durMs: end - start,
    mb: Math.round(ok.reduce((a, p) => a + (p.status === "ok" ? p.mb : 0), 0) * 10) / 10,
    okCount: ok.length,
    exitedCount: procs.filter((p) => p.status === "exited").length,
    failedCount: procs.filter((p) => p.status === "failed").length,
    procs,
  };
}
