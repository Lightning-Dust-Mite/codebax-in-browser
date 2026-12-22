import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeSessionGrowth, summariseRelease, validateSession } from "../src/session-growth.js";
import { navOf, sessionOf } from "./helpers-session.js";

// CIB-45 / CIB-42 acceptance 3 (V2 reclamation: release <= 30 s, no monotonic growth over 100 navigation cycles).
// Offline, synthetic positive and negative cases at the full 100-navigation scale, plus the 30 s boundary.
// No browser is started; this is the analysis layer only (LOCAL_EQUIVALENT_PASS, never a real-browser PASS).

const flat = (n: number): number => 50 + (n % 2);
const released = (ms: number) => ({ createdMs: 1, destroyedMs: ms, releaseMs: ms, lifetimeMs: ms, released: true });
const never = { createdMs: 1, destroyedMs: null, releaseMs: null, lifetimeMs: null, released: false };

describe("100-navigation growth (synthetic)", () => {
  it("positive: a bounded 100-cycle series is PASS", () => {
    const r = analyzeSessionGrowth(sessionOf(100, flat));
    expect(r.verdict).toBe("PASS");
    expect(r.parametersRatified).toBe(false);
  });
  it("negative: net growth just above 10 MB over 100 cycles is FAIL, exactly 10 MB is not", () => {
    // bounded jitter keeps runs short; head/tail means differ by `d`
    const series = (d: number) => (n: number) => 50 + (n % 2) + (n > 90 ? d : 0);
    expect(analyzeSessionGrowth(sessionOf(100, series(11))).verdict).toBe("FAIL");
    expect(analyzeSessionGrowth(sessionOf(100, series(0))).verdict).toBe("PASS");
  });
  it("negative: ten strictly increasing cycles is FAIL even with ~0 net growth; nine is not", () => {
    const ramp = (len: number) => (n: number) => (n > 40 && n <= 40 + len ? 50 + (n - 40) * 0.5 : 50 + (n % 2) * 0.5);
    expect(analyzeSessionGrowth(sessionOf(100, ramp(12))).verdict).toBe("FAIL");
    expect(analyzeSessionGrowth(sessionOf(100, ramp(0))).verdict).toBe("PASS");
  });
  it("never PASS when most tree@pre readings are missing", () => {
    const m = sessionOf(100, flat);
    const samples = m.samples.filter((x) => !(x.name === "pre" && x.cycle > 20));
    expect(analyzeSessionGrowth({ ...m, samples }).verdict).not.toBe("PASS");
  });
});

describe("30 s release at 100-navigation scale (synthetic)", () => {
  const base = sessionOf(100, flat);
  it("positive: 100/100 released within the limit", () => {
    const s = summariseRelease(base);
    expect(s).toMatchObject({ offscreenObserved: 100, releasedWithinLimit: 100, releasedLate: 0, notReleased: 0 });
  });
  it("boundary: exactly 30000 ms is within the limit, 30001 ms is late", () => {
    const navs = [navOf(1, { offscreen: released(30_000) }), navOf(2, { offscreen: released(30_001) })];
    expect(summariseRelease({ ...base, navs })).toMatchObject({ releasedWithinLimit: 1, releasedLate: 1 });
  });
  it("negative: one late (149.9 s) and one never released among 100 is 98/100, never rounded up", () => {
    const navs = base.navs.map((n) =>
      n.nav === 7 ? { ...n, offscreen: released(149_900) } : n.nav === 50 ? { ...n, offscreen: never } : n,
    );
    expect(summariseRelease({ ...base, navs })).toMatchObject({
      offscreenObserved: 100,
      releasedWithinLimit: 98,
      releasedLate: 1,
      notReleased: 1,
    });
  });
  it("a navigation with no offscreen document is not counted as released", () => {
    const navs = base.navs.map((n) =>
      n.nav === 3 ? { ...n, offscreen: { ...never, createdMs: null, released: false } } : n,
    );
    const s = summariseRelease({ ...base, navs });
    expect(s.offscreenObserved).toBe(99);
    expect(s.releasedWithinLimit).toBe(99);
  });
});

// Replay of the committed mvp-1.0 product-path arms (PR #672) through the analyzer. Skipped when the
// evidence directory is absent (e.g. a checkout without docs/).
const evidence = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../docs/engineering/evidence/CIB-20/v2-product-path-mvp10-arms-2026-12-12",
);
describe.skipIf(!existsSync(join(evidence, "active-1.json")))("replay of the committed mvp-1.0 active arms", () => {
  const load = (f: string) => JSON.parse(readFileSync(join(evidence, f), "utf8"));
  it.each([
    ["active-1.json", 13.3],
    ["active-2.json", 24.6],
  ])("%s: valid session, FAIL on tree@pre net growth, release 100/100 within 30 s", (file, net) => {
    const m = load(file);
    expect(validateSession(m)).toEqual([]);
    const r = analyzeSessionGrowth(m);
    expect(r.verdict).toBe("FAIL");
    expect(r.reasons.join()).toContain(`tree@pre: net growth ${net.toFixed(1)} MB exceeds 10 MB`);
    expect(summariseRelease(m)).toMatchObject({ releasedWithinLimit: 100, releasedLate: 0, notReleased: 0 });
  });
});
