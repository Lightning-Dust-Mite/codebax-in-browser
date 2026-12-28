import { describe, expect, it } from "vitest";
import { parseCacheStats } from "../options/jobWire";
import { COUNTER_MAX, createCacheStats } from "./cacheStats";

const clock = (start = 0) => {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
};

describe("cache counters", () => {
  it("starts at zero samples with no build recorded", () => {
    expect(createCacheStats().snapshot()).toEqual({
      hits: 0,
      misses: 0,
      evictions: 0,
      lastBuildMs: null,
      lastFailure: null,
    });
  });

  it("counts hits, misses and evictions", () => {
    const s = createCacheStats();
    s.hit();
    s.hit();
    s.miss();
    s.evicted(3);
    expect(s.snapshot()).toMatchObject({ hits: 2, misses: 1, evictions: 3 });
  });

  it("reset zeroes every counter and the last build, and counting resumes from zero", () => {
    const c = clock();
    const s = createCacheStats(c.now);
    s.hit();
    s.miss();
    s.evicted(2);
    const end = s.startBuild();
    c.advance(40);
    end({ phase: "complete", unit: "none" });
    s.reset();
    expect(s.snapshot()).toEqual({ hits: 0, misses: 0, evictions: 0, lastBuildMs: null, lastFailure: null });
    s.hit();
    expect(s.snapshot().hits).toBe(1);
  });

  it("saturates at the wire bound and never goes negative, fractional or NaN", () => {
    const s = createCacheStats();
    s.evicted(COUNTER_MAX);
    s.evicted(COUNTER_MAX);
    expect(s.snapshot().evictions).toBe(COUNTER_MAX);
    const t = createCacheStats();
    for (const bad of [-1, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 2]) t.evicted(bad);
    expect(t.snapshot().evictions).toBe(0);
    expect(parseCacheStats(s.snapshot())).not.toBeNull(); // the saturated value is still a reply the parser accepts
  });
});

describe("last build", () => {
  const done = { phase: "complete", unit: "none" } as const;

  it("records the duration of a complete or partial build", () => {
    const c = clock(1000);
    const s = createCacheStats(c.now);
    const end = s.startBuild();
    c.advance(250);
    end(done);
    expect(s.snapshot()).toMatchObject({ lastBuildMs: 250, lastFailure: null });
    const again = s.startBuild();
    c.advance(70);
    again({ phase: "partial", unit: "none" });
    expect(s.snapshot().lastBuildMs).toBe(70);
  });

  it("a cancelled build and a build that never finished (worker interrupted) are not a success duration", () => {
    const c = clock();
    const s = createCacheStats(c.now);
    const first = s.startBuild();
    c.advance(10);
    first(done);
    const cancelled = s.startBuild();
    c.advance(5000);
    cancelled({ phase: "cancelled", unit: "none" });
    s.startBuild(); // never ended: the worker died, nothing calls back
    c.advance(9000);
    expect(s.snapshot().lastBuildMs).toBe(10); // still the earlier success, not 5000 and not 9000
    const fresh = createCacheStats(c.now);
    fresh.startBuild();
    expect(fresh.snapshot()).toMatchObject({ lastBuildMs: null, lastFailure: null });
  });

  it("a failed build records its machine reason and no duration; a later success clears the failure", () => {
    const c = clock();
    const s = createCacheStats(c.now);
    const a = s.startBuild();
    c.advance(900);
    a({ phase: "failed", unit: "none", reason: "rate-limited" });
    expect(s.snapshot()).toMatchObject({ lastBuildMs: null, lastFailure: "rate-limited" });
    const b = s.startBuild();
    c.advance(30);
    b(done);
    expect(s.snapshot()).toMatchObject({ lastBuildMs: 30, lastFailure: null });
  });

  it("a reason that is not a short machine code is stored as the generic one, never as free text", () => {
    const s = createCacheStats();
    s.startBuild()({ phase: "failed", unit: "none", reason: "Error: https://github.com/o/r failed at /Users/x" });
    expect(s.snapshot().lastFailure).toBe("unavailable");
    s.startBuild()({ phase: "failed", unit: "none" });
    expect(s.snapshot().lastFailure).toBe("unavailable");
  });

  it("a clock that goes backwards or is not finite never yields a negative or NaN duration", () => {
    const back = clock(100);
    const s = createCacheStats(back.now);
    const end = s.startBuild();
    back.advance(-50);
    end(done);
    expect(s.snapshot().lastBuildMs).toBe(0);
    let n = 0;
    const odd = createCacheStats(() => (n++ === 0 ? 0 : Number.NaN));
    odd.startBuild()(done);
    expect(odd.snapshot().lastBuildMs).toBeNull();
  });
});
