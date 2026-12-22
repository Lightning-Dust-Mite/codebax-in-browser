import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeSessionGrowth, SESSION_GROWTH, summariseRelease, validateSession } from "../src/session-growth.js";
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
  const tree = (r: ReturnType<typeof analyzeSessionGrowth>) => r.judgements["tree@pre"];
  // Integer MB values keep the head/tail means exact; navs 91..100 are raised by `d` over navs 1..10.
  const stepped = (d: number) => (n: number) => 50 + (n % 2) + (n > 90 ? d : 0);
  it("net growth: exactly 10 MB is PASS, 10.1 MB is FAIL (measured tree@pre netMb, bounded runs)", () => {
    const at = tree(analyzeSessionGrowth(sessionOf(100, stepped(10))));
    expect(at.netMb).toBe(10);
    expect(at.longestIncreasingRun).toBeLessThan(SESSION_GROWTH.maxIncreasingRun);
    expect(at.verdict).toBe("PASS");
    const above = analyzeSessionGrowth(sessionOf(100, stepped(10.1)));
    expect(tree(above).netMb).toBeCloseTo(10.1, 6);
    expect(tree(above).verdict).toBe("FAIL");
    expect(tree(above).reasons.join()).toContain("net growth");
    expect(above.verdict).toBe("FAIL");
  });
  it("net growth: a bounded series has netMb 0 and PASS", () => {
    const j = tree(analyzeSessionGrowth(sessionOf(100, stepped(0))));
    expect(j.netMb).toBe(0);
    expect(j.verdict).toBe("PASS");
  });
  // The run counts its first point and a flat neighbour breaks it. Value 50 elsewhere, so a ramp that
  // starts at nav 40 (value 50, equal to nav 39) has `len` points when it climbs for len - 1 steps.
  const ramp = (len: number) => (n: number) => (n >= 40 && n < 40 + len ? 50 + (n - 40) * 0.5 : 50);
  it("increasing run: exactly 9 points is PASS, exactly 10 points is FAIL, both with bounded net growth", () => {
    const nine = tree(analyzeSessionGrowth(sessionOf(100, ramp(9))));
    expect(nine.longestIncreasingRun).toBe(9);
    expect(nine.netMb).toBe(0);
    expect(nine.verdict).toBe("PASS");
    const ten = analyzeSessionGrowth(sessionOf(100, ramp(10)));
    expect(tree(ten).longestIncreasingRun).toBe(10);
    expect(tree(ten).netMb).toBe(0);
    expect(tree(ten).verdict).toBe("FAIL");
    expect(tree(ten).reasons.join()).toContain("strictly increasing run of 10 navigations");
    expect(ten.verdict).toBe("FAIL");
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

// Replay of the committed mvp-1.0 product-path arms (PR #672) through the analyzer. Skipped only when the
// whole evidence directory is absent (a checkout without docs/); a present directory with a missing file fails.
const evidence = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../docs/engineering/evidence/CIB-20/v2-product-path-mvp10-arms-2026-12-12",
);
describe.skipIf(!existsSync(evidence))("replay of the committed mvp-1.0 active arms", () => {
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
