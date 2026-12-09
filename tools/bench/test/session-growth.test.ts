import { describe, expect, it } from "vitest";
import {
  analyzeSessionGrowth,
  extReading,
  judgeSeries,
  SESSION_GROWTH,
  summariseRelease,
  validateSession,
} from "../src/session-growth.js";
import { extProc, navOf, sampleOf, sessionOf } from "./helpers-session.js";

const flat = (n: number): number => 50 + (n % 2); // bounded, not monotonic

describe("extReading", () => {
  it("sums live extension processes and ignores the browser process", () => {
    const s = sampleOf("pre", 1, [{ pid: 1, kind: "browser", status: "ok", mb: 200 }, extProc(40, 2), extProc(5, 3)]);
    expect(extReading(s)).toEqual({ state: "alive", mb: 45 });
  });
  it("reports absent, never zero, when the extension process has exited", () => {
    expect(extReading(sampleOf("pre", 1, [extProc(null)]))).toEqual({ state: "absent" });
    expect(extReading(sampleOf("pre", 1, []))).toEqual({ state: "absent" });
  });
  it("reports unreliable when a live extension process could not be measured", () => {
    const failed = { pid: 9, kind: "renderer+ext", status: "failed" as const, reason: "boom" };
    expect(extReading(sampleOf("pre", 1, [extProc(40, 2), failed]))).toEqual({ state: "unreliable" });
  });
});

describe("judgeSeries", () => {
  const pts = (vals: Array<number | null>) => vals.map((mb, i) => ({ nav: i + 1, mb }));
  it("passes a bounded series", () => {
    const j = judgeSeries(pts(Array.from({ length: 100 }, (_, i) => flat(i))), 100);
    expect(j.verdict).toBe("PASS");
    expect(j.netMb).toBeLessThanOrEqual(SESSION_GROWTH.netBoundMb);
  });
  it("fails net growth above the bound", () => {
    const j = judgeSeries(pts(Array.from({ length: 100 }, (_, i) => (i < 50 ? 50 : 70) + (i % 2))), 100);
    expect(j.verdict).toBe("FAIL");
    expect(j.reasons.join()).toContain("net growth");
  });
  it("breaks a run at an equal value", () => {
    const vals = Array.from({ length: 100 }, () => 50);
    for (let i = 30; i < 45; i++) vals[i] = 50 + (i - 29) * 0.01;
    vals[37] = vals[36] ?? 50; // an equal neighbour is not an increase, so no run reaches 10
    expect(judgeSeries(pts(vals), 100).longestIncreasingRun).toBeLessThan(10);
  });
  it("a run of 9 points is not monotonic growth, a run of 10 points (the proposed length) is, even with a tiny net change", () => {
    const rising = (count: number) => {
      const v = Array.from({ length: 100 }, () => 50);
      for (let i = 0; i < count; i++) v[30 + i] = 50 + (i + 1) * 0.01; // the base value before them makes the run count + 1 points
      return v;
    };
    const nine = judgeSeries(pts(rising(8)), 100);
    const ten = judgeSeries(pts(rising(9)), 100);
    expect(nine.longestIncreasingRun).toBe(9);
    expect(nine.verdict).toBe("PASS");
    expect(ten.longestIncreasingRun).toBe(10);
    expect(ten.verdict).toBe("FAIL");
    expect(ten.netMb).toBeLessThan(SESSION_GROWTH.netBoundMb);
  });
  it("never reads a missing point as zero: a null makes the verdict NOT_VERIFIED, not PASS", () => {
    const vals = Array.from({ length: 100 }, (_, i) => flat(i));
    const j = judgeSeries(pts(vals.map((v, i) => (i === 50 ? null : v))), 100);
    expect(j.verdict).toBe("NOT_VERIFIED");
    expect(j.reasons.join()).toContain("without a measured point");
  });
  it("a null in the series resets the increasing run instead of being skipped", () => {
    const vals: Array<number | null> = Array.from({ length: 100 }, () => 50);
    for (let i = 30; i < 47; i++) vals[i] = i === 38 ? null : 50 + (i - 29) * 0.01; // 8 rising, a gap, 8 more rising
    expect(judgeSeries(pts(vals), 100).longestIncreasingRun).toBeLessThan(10);
  });
  it("is NOT_VERIFIED with too few navigations or too few measured points", () => {
    expect(judgeSeries(pts(Array.from({ length: 50 }, (_, i) => flat(i))), 100).verdict).toBe("NOT_VERIFIED");
    expect(judgeSeries(pts(Array.from({ length: 15 }, (_, i) => flat(i))), 15).verdict).toBe("NOT_VERIFIED");
  });
});

describe("judgeSeries boundaries", () => {
  const pts = (vals: Array<number | null>) => vals.map((mb, i) => ({ nav: i + 1, mb }));
  const step = (net: number) => Array.from({ length: 100 }, (_, i) => 50 + (i >= 50 ? net : 0) + (i % 2));
  it("net growth of exactly the bound is not a failure; just above is", () => {
    expect(judgeSeries(pts(step(SESSION_GROWTH.netBoundMb)), 100).verdict).toBe("PASS");
    expect(judgeSeries(pts(step(SESSION_GROWTH.netBoundMb + 1)), 100).verdict).toBe("FAIL");
  });
});

describe("tree series reliability", () => {
  it("an unreliable tree sample is not a measured point", () => {
    const s = sessionOf(100, (n) => 50 + (n % 2));
    const failed = { pid: 99, kind: "gpu", status: "failed" as const, reason: "x" };
    const samples = s.samples.map((x) =>
      x.name === "pre" && x.cycle === 5 ? { ...x, procs: [...x.procs, failed], failedCount: 1 } : x,
    );
    const r = analyzeSessionGrowth({ ...s, samples });
    expect(r.judgements["tree@pre"].series[4]?.mb).toBeNull();
    expect(r.verdict).toBe("NOT_VERIFIED");
  });
});

describe("analyzeSessionGrowth", () => {
  it("labels every report as proposed parameters, never ratified", () => {
    const r = analyzeSessionGrowth(sessionOf(100, flat));
    expect(r.parametersRatified).toBe(false);
    expect(r.label).toContain("proposed");
    expect(r.verdict).toBe("PASS");
    expect(r.thresholds).toEqual(SESSION_GROWTH);
  });
  it("carries the disclosure strings in every report: 10 MB floor, ext@pre empty, unratified", () => {
    const r = analyzeSessionGrowth(sessionOf(100, flat));
    const text = r.limitations.join("\n");
    expect(text).toContain("minimum detectable net growth is 10 MB over 100 navigations");
    expect(text).toContain("ext@pre is empty");
    expect(text).toContain("unratified");
    expect(r.parametersRatified).toBe(false);
  });
  it("FAILs a growing extension footprint on the primary series", () => {
    const r = analyzeSessionGrowth(sessionOf(100, (n) => 40 + n * 0.5));
    expect(r.verdict).toBe("FAIL");
  });
  it("is NOT_VERIFIED, never PASS, when the session did not complete", () => {
    const r = analyzeSessionGrowth(sessionOf(100, flat, { outcome: "aborted", error: "browser exited" }));
    expect(r.verdict).toBe("NOT_VERIFIED");
    expect(r.reasons.join()).toContain("aborted");
  });
  it("is NOT_VERIFIED when navigation records are missing", () => {
    const s = sessionOf(100, flat);
    const r = analyzeSessionGrowth({ ...s, navs: s.navs.slice(0, 90) });
    expect(r.verdict).toBe("NOT_VERIFIED");
  });
  it("the extension process being absent at the baseline is a reclamation observation, not a gap in the verdict", () => {
    const r = analyzeSessionGrowth(sessionOf(100, (n) => (n % 10 === 0 ? null : flat(n))));
    expect(r.verdict).toBe("PASS");
    expect(r.extensionProcessAbsent.atBaseline).toBe(10);
    expect(r.judgements["ext@pre"].verdict).toBe("NOT_VERIFIED");
  });
  it("is NOT_VERIFIED when a chosen series has no measured point, even if the other chosen series passes", () => {
    const r = analyzeSessionGrowth(
      sessionOf(100, (n) => (n % 10 === 0 ? null : flat(n))),
      ["ext@pre", "tree@pre"],
    );
    expect(r.verdict).toBe("NOT_VERIFIED");
  });
  it("FAILs when any chosen series fails, even if another passes", () => {
    const grow = sessionOf(100, flat);
    const samples = grow.samples.map((s) =>
      s.name === "post_+0s"
        ? {
            ...s,
            procs: s.procs.map((p) =>
              p.kind.includes("+ext") && p.status === "ok" ? { ...p, mb: p.mb + s.cycle } : p,
            ),
            mb: s.mb + s.cycle,
          }
        : s,
    );
    const r = analyzeSessionGrowth({ ...grow, samples });
    expect(r.judgements["tree@pre"].verdict).toBe("PASS");
    expect(r.judgements["ext@post_+0s"].verdict).toBe("FAIL");
    expect(r.verdict).toBe("FAIL");
  });
  it("reports reclamation per navigation as post offset minus baseline, null when unmeasured", () => {
    const r = analyzeSessionGrowth(sessionOf(100, (n) => (n === 2 ? null : 50)));
    expect(r.reclaimMb[0]?.deltaMbByOffset["post_+0s"]).toBe(5);
    expect(r.reclaimMb[0]?.deltaMbByOffset["post_+30s"]).toBe(0);
    expect(r.reclaimMb[1]?.deltaMbByOffset["post_+0s"]).toBeNull();
  });
  it("can judge another series", () => {
    expect(analyzeSessionGrowth(sessionOf(100, flat), ["tree@pre"]).primarySeries).toEqual(["tree@pre"]);
  });
});

describe("summariseRelease", () => {
  const base = sessionOf(4, flat);
  it("counts released in time, late, and never released as separate outcomes", () => {
    const navs = [
      navOf(1),
      navOf(2, {
        offscreen: { createdMs: 1, destroyedMs: 40_000, releaseMs: 40_000, lifetimeMs: 40_000, released: true },
      }),
      navOf(3, { offscreen: { createdMs: 1, destroyedMs: null, releaseMs: null, lifetimeMs: null, released: false } }),
      navOf(4, {
        offscreen: { createdMs: null, destroyedMs: null, releaseMs: null, lifetimeMs: null, released: false },
      }),
    ];
    expect(summariseRelease({ ...base, navs })).toMatchObject({
      offscreenObserved: 3,
      releasedWithinLimit: 1,
      releasedLate: 1,
      notReleased: 1,
    });
  });
  it("never counts a missing release time as released", () => {
    const navs = [
      navOf(1, { offscreen: { createdMs: 1, destroyedMs: 9, releaseMs: null, lifetimeMs: null, released: true } }),
    ];
    expect(summariseRelease({ ...base, navs }).notReleased).toBe(1);
  });
});

describe("validateSession", () => {
  it("accepts a well-formed session and rejects shape errors", () => {
    expect(validateSession(sessionOf(3, flat))).toEqual([]);
    expect(validateSession(null)).toEqual(["not an object"]);
    expect(validateSession({ ...sessionOf(3, flat), kind: "x" })).toContain("kind must be product-path-session");
    expect(validateSession({ ...sessionOf(3, flat), outcome: "aborted" })).toContain(
      "an outcome other than complete requires an error message",
    );
    expect(validateSession({ ...sessionOf(3, flat), samples: [{}] })).toContain("samples[0] malformed");
  });
});

describe("storage fields from the product-path runner", () => {
  it("an extra `storage` on samples and navs neither invalidates the session nor changes the analysis", () => {
    const plain = sessionOf(12, flat);
    const withStorage = {
      ...plain,
      navs: plain.navs.map((n) => ({ ...n, storage: { source: "page-origin", usageBytes: 1048576, quotaBytes: 5e9 } })),
      samples: plain.samples.map((s, i) => ({
        ...s,
        ...(s.name === "post_+0s"
          ? { storage: i % 2 === 0 ? null : { source: "x", usageBytes: 1, quotaBytes: 2 } }
          : {}),
      })),
    };
    expect(validateSession(withStorage)).toEqual([]);
    expect(analyzeSessionGrowth(withStorage as never)).toEqual(analyzeSessionGrowth(plain));
  });
});
