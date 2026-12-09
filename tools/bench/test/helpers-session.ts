import type { ProcOutcome, Sample } from "../src/sampler.js";
import { type NavRecord, postName, type SessionMeasurementV1 } from "../src/session-growth.js";

export const extProc = (mb: number | null, pid = 20): ProcOutcome =>
  mb === null ? { pid, kind: "renderer+ext", status: "exited" } : { pid, kind: "renderer+ext", status: "ok", mb };
const browser: ProcOutcome = { pid: 10, kind: "browser", status: "ok", mb: 100 };

export function sampleOf(name: string, cycle: number, procs: readonly ProcOutcome[]): Sample {
  const ok = procs.filter((p) => p.status === "ok");
  return {
    name,
    cycle,
    tStartMs: cycle * 1000,
    durMs: 5,
    mb: Math.round(ok.reduce((a, p) => a + (p.status === "ok" ? p.mb : 0), 0) * 10) / 10,
    okCount: ok.length,
    exitedCount: procs.filter((p) => p.status === "exited").length,
    failedCount: procs.filter((p) => p.status === "failed").length,
    procs,
  };
}

export const navOf = (nav: number, over: Partial<NavRecord> = {}): NavRecord => ({
  nav,
  sha: nav.toString(16).padStart(40, "0"),
  indexReply: { status: "started" },
  terminal: { phase: "complete", tMs: nav * 1000 },
  offscreen: {
    createdMs: nav * 1000 - 500,
    destroyedMs: nav * 1000 + 5000,
    releaseMs: 5000,
    lifetimeMs: 5500,
    released: true,
  },
  apiCalls: 3,
  workerBefore: "stopped",
  ...over,
});

/** `ext(n)` gives the extension MB at the baseline of navigation n (null: no live extension process). */
export function sessionOf(
  navs: number,
  ext: (n: number) => number | null,
  over: Partial<SessionMeasurementV1> = {},
): SessionMeasurementV1 {
  const samples: Sample[] = [];
  for (let n = 1; n <= navs; n++) {
    samples.push(sampleOf("pre", n, [browser, extProc(ext(n))]));
    for (const o of [0, 10, 20, 30])
      samples.push(sampleOf(postName(o), n, [browser, extProc((ext(n) ?? 50) + (o === 0 ? 5 : 0))]));
  }
  return {
    schemaVersion: 1,
    kind: "product-path-session",
    outcome: "complete",
    plan: { navigations: navs, offsetsS: [0, 10, 20, 30], releaseLimitMs: 30_000, recycleAfterCalls: 36 },
    provenance: { chromeVersion: "x" },
    perturbations: [],
    navs: Array.from({ length: navs }, (_, i) => navOf(i + 1)),
    samples,
    cleanupFailures: [],
    ...over,
  };
}
