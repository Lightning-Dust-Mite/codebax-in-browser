import { describe, expect, it } from "vitest";
import { BUDGETS } from "../src/budgets.js";
import {
  checkIdleBudget,
  checkNetworkIsolation,
  closeDuringInitScenario,
  concurrentTabsScenario,
  duplicateAnalysisScenario,
  idleBudgetScenario,
  type NetworkRequest,
  navCyclesScenario,
  networkIsolationScenario,
  type ScenarioHost,
  type TabId,
  V2_SCENARIOS,
} from "../src/scenarios.js";

interface FakeOptions {
  idleMiB?: number | null;
  releaseMs?: number | null;
  ackMs?: number;
  leakDocs?: boolean;
  coalesce?: boolean;
  polls?: number;
  requests?: NetworkRequest[];
  shareAnalysis?: boolean;
  noDoc?: boolean;
  calls?: Record<string, number>;
}

/** In-memory host: one offscreen document per tab with a running analysis; released when its tab navigates or closes. */
function fakeHost(o: FakeOptions = {}): ScenarioHost & { nextTab: number } {
  const docs = new Map<TabId, string>();
  const keys = new Map<string, string>();
  let seq = 0;
  const count = (n: string): void => {
    if (o.calls) o.calls[n] = (o.calls[n] ?? 0) + 1;
  };
  const release = (tab: TabId): void => {
    if (!o.leakDocs) docs.delete(tab);
  };
  return {
    nextTab: 1,
    openTab() {
      count("openTab");
      return Promise.resolve(this.nextTab++);
    },
    closeTab(tab) {
      release(tab);
      return Promise.resolve();
    },
    navigate(tab) {
      count("navigate");
      release(tab);
      return Promise.resolve();
    },
    startAnalysis(tab, key) {
      count("startAnalysis");
      if (o.shareAnalysis) {
        docs.set(tab, "shared");
        return Promise.resolve({ analysisId: "shared", coalesced: false });
      }
      if (o.noDoc) return Promise.resolve({ analysisId: `a${++seq}`, coalesced: false });
      const k = `${tab}:${key}`;
      const existing = keys.get(k);
      if (existing !== undefined && o.coalesce !== false && docs.has(tab))
        return Promise.resolve({ analysisId: existing, coalesced: true });
      const id = `a${++seq}`;
      keys.set(k, id);
      docs.set(tab, id);
      return Promise.resolve({ analysisId: id, coalesced: false });
    },
    closeDuringInit(tab) {
      release(tab);
      return Promise.resolve({ ackMs: o.ackMs ?? 40 });
    },
    awaitReleased: () => Promise.resolve(o.releaseMs === undefined ? 120 : o.releaseMs),
    idleMiB: () => Promise.resolve(o.idleMiB === undefined ? 22 : o.idleMiB),
    offscreenCount: () => docs.size,
    idlePollCount: () => o.polls ?? 0,
    networkRequests: () => o.requests ?? [{ url: "chrome-extension://abc/offscreen.html" }],
  };
}

describe("checkIdleBudget", () => {
  it("accepts a footprint at exactly the budget", () => {
    expect(checkIdleBudget("t", BUDGETS.idleMiBPerTab)).toEqual([]);
  });
  it("rejects a footprint over the budget", () => {
    expect(checkIdleBudget("t", 30.1)).toHaveLength(1);
  });
  it("rejects NaN, infinite and negative readings", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1]) expect(checkIdleBudget("t", bad)).toHaveLength(1);
  });
  it("treats an unreliable reading as a violation, never as zero", () => {
    expect(checkIdleBudget("t", null)).toEqual(["t: idle footprint unreliable"]);
  });
});

describe("checkNetworkIsolation", () => {
  it("allows only in-package requests", () => {
    expect(
      checkNetworkIsolation([{ url: "chrome-extension://x/a.js" }, { url: "blob:chrome-extension://x/1" }]),
    ).toEqual([]);
  });
  it("fails when nothing was observed (observer inactive)", () => {
    expect(checkNetworkIsolation([])).toEqual(["no network observations (observer inactive)"]);
  });
  it("does not flag an in-package URL that merely looks like telemetry", () => {
    expect(checkNetworkIsolation([{ url: "chrome-extension://x/segment.js" }])).toEqual([]);
  });
  it("flags external requests and telemetry separately", () => {
    const v = checkNetworkIsolation([{ url: "https://example.com/x" }, { url: "https://t.example/analytics" }]);
    expect(v).toEqual(["external request: https://example.com/x", "telemetry request: https://t.example/analytics"]);
  });
});

describe("navCyclesScenario", () => {
  it("passes 100 clean cycles by default", async () => {
    expect(await navCyclesScenario(fakeHost())).toEqual({ scenario: "nav-cycles", verdict: "PASS", violations: [] });
  });
  it("reports every cycle when documents leak", async () => {
    const r = await navCyclesScenario(fakeHost({ leakDocs: true }), 5);
    expect(r.verdict).toBe("FAIL");
    expect(r.violations.filter((x) => x.includes("left"))).toHaveLength(5);
  });
  it("fails when release never happens", async () => {
    const r = await navCyclesScenario(fakeHost({ releaseMs: null }), 2);
    expect(r.violations[0]).toContain("not released within 30000 ms");
  });
  it("fails when release is slower than the budget", async () => {
    const r = await navCyclesScenario(fakeHost({ releaseMs: 30_001 }), 1);
    expect(r.violations[0]).toContain("exceeds 30000 ms");
  });
  it("performs exactly 100 open/analyse/navigate cycles by default", async () => {
    const calls: Record<string, number> = {};
    await navCyclesScenario(fakeHost({ calls }));
    expect(calls).toEqual({ openTab: 1, startAnalysis: 100, navigate: 100 });
  });
  it("fails on idle polling", async () => {
    const r = await navCyclesScenario(fakeHost({ polls: 1 }), 1);
    expect(r.violations).toContain("idle polling observed: 1 request(s)");
  });
});

describe("concurrentTabsScenario", () => {
  it("passes with isolated documents per tab", async () => {
    expect((await concurrentTabsScenario(fakeHost(), 4)).verdict).toBe("PASS");
  });
  it("fails when documents outlive their tabs", async () => {
    const r = await concurrentTabsScenario(fakeHost({ leakDocs: true }), 2);
    expect(r.verdict).toBe("FAIL");
  });
});

describe("concurrentTabsScenario violations", () => {
  it("fails when tabs share one analysis", async () => {
    const r = await concurrentTabsScenario(fakeHost({ shareAnalysis: true }), 3);
    expect(r.violations).toContain("tabs shared analyses: 1 distinct for 3 tabs");
  });
  it("fails when the offscreen count does not match the tabs", async () => {
    const r = await concurrentTabsScenario(fakeHost({ noDoc: true }), 3);
    expect(r.violations).toContain("expected 3 offscreen documents, saw 0");
  });
  it("fails when a tab is over its idle budget", async () => {
    expect((await concurrentTabsScenario(fakeHost({ idleMiB: 31 }), 2)).violations).toHaveLength(2);
  });
});

describe("duplicateAnalysisScenario", () => {
  it("passes when the duplicate coalesces onto one analysis", async () => {
    expect((await duplicateAnalysisScenario(fakeHost())).verdict).toBe("PASS");
  });
  it("fails when a duplicate starts a second analysis", async () => {
    const r = await duplicateAnalysisScenario(fakeHost({ coalesce: false }));
    expect(r.violations).toContain("duplicate request was not coalesced");
    expect(r.violations).toContain("duplicate request started a second analysis");
  });
});

describe("networkIsolationScenario", () => {
  it("passes with in-package traffic only", async () => {
    expect((await networkIsolationScenario(fakeHost())).verdict).toBe("PASS");
  });
  it("fails on a telemetry request", async () => {
    const r = await networkIsolationScenario(fakeHost({ requests: [{ url: "https://x.example/telemetry" }] }));
    expect(r.violations).toEqual(["telemetry request: https://x.example/telemetry"]);
  });
});

describe("closeDuringInitScenario", () => {
  it("passes at exactly the cancel-ack budget", async () => {
    expect((await closeDuringInitScenario(fakeHost({ ackMs: BUDGETS.cancelAckMs }))).verdict).toBe("PASS");
  });
  it("fails on a NaN or negative ack", async () => {
    expect((await closeDuringInitScenario(fakeHost({ ackMs: Number.NaN }))).verdict).toBe("FAIL");
    expect((await closeDuringInitScenario(fakeHost({ ackMs: -5 }))).verdict).toBe("FAIL");
  });
  it("fails when the ack is late", async () => {
    const r = await closeDuringInitScenario(fakeHost({ ackMs: 251 }));
    expect(r.violations).toEqual(["cancel ack 251 ms exceeds 250 ms"]);
  });
  it("fails when a document is left behind", async () => {
    expect((await closeDuringInitScenario(fakeHost({ leakDocs: true }))).violations).toContain(
      "1 offscreen document(s) left",
    );
  });
});

describe("idleBudgetScenario (30 MiB)", () => {
  it("passes at 30 MiB", async () => {
    expect((await idleBudgetScenario(fakeHost({ idleMiB: 30 }))).verdict).toBe("PASS");
  });
  it("fails over 30 MiB", async () => {
    expect((await idleBudgetScenario(fakeHost({ idleMiB: 31 }))).verdict).toBe("FAIL");
  });
  it("fails on an unreliable sample", async () => {
    expect((await idleBudgetScenario(fakeHost({ idleMiB: null }))).verdict).toBe("FAIL");
  });
});

describe("V2_SCENARIOS", () => {
  it("lists every scenario once and all pass on a healthy host", async () => {
    expect(new Set(V2_SCENARIOS.map(([n]) => n)).size).toBe(6);
    for (const [name, run] of V2_SCENARIOS) {
      const r = await run(fakeHost());
      expect(r.scenario).toBe(name);
      expect(r).toMatchObject({ verdict: "PASS", violations: [] });
    }
  });
});
