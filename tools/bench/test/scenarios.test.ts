import { describe, expect, it } from "vitest";
import { BUDGETS } from "../src/budgets.js";
import {
  checkIdleBudget,
  checkNetworkIsolation,
  closeDuringInitScenario,
  duplicateAnalysisScenario,
  idleBudgetScenario,
  type NetworkRequest,
  navCyclesScenario,
  networkIsolationScenario,
  type ScenarioHost,
  secondTabSameSnapshotScenario,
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
  /** What a second tab asking for a running key gets: coalesce (default), a busy refusal, or a (wrong) second analysis. */
  secondTab?: "coalesce" | "busy" | "duplicate";
  /** Bug simulation: closing any tab cancels every running analysis. */
  closeCancelsAll?: boolean;
  /** Bug simulation: the first request claims it coalesced although nothing was running. */
  firstCoalesced?: boolean;
  /** The first tab's analysis finishes normally before tab 2 closes (a completion, not a cancellation). */
  finishEarly?: boolean;
  /** Idle MiB of tab 2 only. */
  idleMiBTab2?: number | null;
  /** Bug simulation: every request is refused, even the first. */
  refuseAll?: boolean;
  /** Bug simulation: the second tab is told it coalesced, but onto a different analysis. */
  badCoalesce?: boolean;
  /** Bug simulation: a stray offscreen document appears when a tab closes. */
  strayDocAfterClose?: boolean;
  calls?: Record<string, number>;
}

/** In-memory host: one offscreen document with a running analysis; released when its tab navigates or closes. */
function fakeHost(o: FakeOptions = {}): ScenarioHost & { nextTab: number } {
  const docs = new Map<TabId, string>();
  const keys = new Map<string, string>();
  const owner = new Map<string, TabId>(); // analysisId -> owning tab
  const active = new Set<string>();
  let cancelled = 0;
  let runs = 0;
  let seq = 0;
  const count = (n: string): void => {
    if (o.calls) o.calls[n] = (o.calls[n] ?? 0) + 1;
  };
  const release = (tab: TabId): void => {
    if (o.leakDocs) return;
    docs.delete(tab);
    for (const [id, t] of owner) if ((t === tab || o.closeCancelsAll) && active.delete(id)) cancelled += 1;
  };
  const start = (tab: TabId, key: string): { analysisId: string; coalesced: boolean } => {
    const id = `a${++seq}`;
    runs += 1;
    keys.set(key, id);
    owner.set(id, tab);
    active.add(id);
    docs.set(tab, id);
    return { analysisId: id, coalesced: false };
  };
  return {
    nextTab: 1,
    openTab() {
      count("openTab");
      return Promise.resolve(this.nextTab++);
    },
    closeTab(tab) {
      if (o.finishEarly && tab !== 1) active.clear(); // tab 1's analysis completes normally: not counted as cancelled
      release(tab);
      if (o.strayDocAfterClose) docs.set(-tab, "stray");
      return Promise.resolve();
    },
    navigate(tab) {
      count("navigate");
      release(tab);
      return Promise.resolve();
    },
    startAnalysis(tab, key) {
      count("startAnalysis");
      if (o.firstCoalesced && runs === 0) return Promise.resolve({ analysisId: "a-claimed", coalesced: true });
      if (o.refuseAll) return Promise.resolve({ analysisId: "", coalesced: false, refused: "busy" as const });
      const existing = keys.get(key);
      if (existing !== undefined && active.has(existing)) {
        if (o.badCoalesce && owner.get(existing) !== tab)
          return Promise.resolve({ analysisId: "other", coalesced: true });
        if (owner.get(existing) === tab) {
          if (o.coalesce !== false) return Promise.resolve({ analysisId: existing, coalesced: true });
        } else if (o.secondTab === "busy")
          return Promise.resolve({ analysisId: "", coalesced: false, refused: "busy" as const });
        else if (o.secondTab === "duplicate") {
          return Promise.resolve(start(tab, key));
        } else return Promise.resolve({ analysisId: existing, coalesced: true });
      }
      return Promise.resolve(start(tab, key));
    },
    closeDuringInit(tab) {
      release(tab);
      return Promise.resolve({ ackMs: o.ackMs ?? 40 });
    },
    awaitReleased: () => Promise.resolve(o.releaseMs === undefined ? 120 : o.releaseMs),
    idleMiB: (tab) =>
      Promise.resolve(
        tab === 2 && o.idleMiBTab2 !== undefined ? o.idleMiBTab2 : o.idleMiB === undefined ? 22 : o.idleMiB,
      ),
    offscreenCount: () => docs.size,
    analysisRuns: () => runs,
    cancelledAnalyses: () => cancelled,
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

describe("secondTabSameSnapshotScenario", () => {
  it("passes when the second tab is coalesced, and records it", async () => {
    const r = await secondTabSameSnapshotScenario(fakeHost());
    expect(r).toMatchObject({ verdict: "PASS", violations: [] });
    expect(r.notes).toContain("second tab outcome: coalesced");
  });
  it("passes when the second tab is refused as busy, and records it", async () => {
    const r = await secondTabSameSnapshotScenario(fakeHost({ secondTab: "busy" }));
    expect(r).toMatchObject({ verdict: "PASS", violations: [] });
    expect(r.notes).toContain("second tab outcome: refused as busy");
  });
  it("says the 2 MiB per additional tab budget is not judged", async () => {
    const r = await secondTabSameSnapshotScenario(fakeHost());
    expect(r.notes?.join()).toContain("2 MiB per additional same-snapshot tab: not judged");
  });
  it("fails when two analyses start for one key", async () => {
    const r = await secondTabSameSnapshotScenario(fakeHost({ secondTab: "duplicate" }));
    expect(r.verdict).toBe("FAIL");
    expect(r.violations).toContain("second tab started a second analysis");
    expect(r.violations).toContain("expected 1 analyzer run for the snapshot, saw 2");
  });
  it("fails on a second offscreen document while both tabs are open", async () => {
    const r = await secondTabSameSnapshotScenario(fakeHost({ secondTab: "duplicate" }));
    expect(r.violations).toContain("expected at most 1 offscreen document, saw 2");
  });
  it("fails on a stray offscreen document that appears when tab 2 closes", async () => {
    const r = await secondTabSameSnapshotScenario(fakeHost({ strayDocAfterClose: true }));
    expect(r.violations).toContain("expected at most 1 offscreen document after closing tab 2, saw 2");
    expect(r.violations).not.toContain("expected at most 1 offscreen document, saw 2");
  });
  it("fails when the first request claims it coalesced although nothing was running", async () => {
    const r = await secondTabSameSnapshotScenario(fakeHost({ firstCoalesced: true }));
    expect(r.violations).toContain("first request must start the analysis");
  });
  it("judges tab 2's own idle budget (30 MiB per tab), an unreliable sample included", async () => {
    const over = await secondTabSameSnapshotScenario(fakeHost({ idleMiBTab2: 31 }));
    expect(over.violations).toContain("tab 2: idle 31 MiB exceeds 30 MiB");
    expect((await secondTabSameSnapshotScenario(fakeHost({ idleMiBTab2: 30 }))).verdict).toBe("PASS");
    expect((await secondTabSameSnapshotScenario(fakeHost({ idleMiBTab2: null }))).violations).toContain(
      "tab 2: idle footprint unreliable",
    );
  });
  it("a normal completion of tab 1's analysis before tab 2 closes is not a cancellation", async () => {
    expect((await secondTabSameSnapshotScenario(fakeHost({ finishEarly: true }))).verdict).toBe("PASS");
  });
  it("fails when even the first request is refused", async () => {
    const r = await secondTabSameSnapshotScenario(fakeHost({ refuseAll: true }));
    expect(r.violations).toContain("first request must start the analysis");
  });
  it("fails when the second tab claims to coalesce onto a different analysis", async () => {
    const r = await secondTabSameSnapshotScenario(fakeHost({ badCoalesce: true }));
    expect(r.violations).toContain("second tab started a second analysis");
  });
  it("fails when closing tab 2 cancels tab 1's analysis", async () => {
    const r = await secondTabSameSnapshotScenario(fakeHost({ closeCancelsAll: true }));
    expect(r.violations).toContain("closing the second tab cancelled the first tab's analysis");
  });
  it("fails when documents outlive their tabs or release is late", async () => {
    expect((await secondTabSameSnapshotScenario(fakeHost({ leakDocs: true }))).verdict).toBe("FAIL");
    expect((await secondTabSameSnapshotScenario(fakeHost({ releaseMs: 30_001 }))).verdict).toBe("FAIL");
    expect((await secondTabSameSnapshotScenario(fakeHost({ releaseMs: null }))).verdict).toBe("FAIL");
  });
  it("fails when tab 1 is over its idle budget, reads an unreliable sample as a failure, and on idle polling", async () => {
    expect((await secondTabSameSnapshotScenario(fakeHost({ idleMiB: 31 }))).violations.join()).toContain(
      "tab 1: idle 31 MiB",
    );
    expect((await secondTabSameSnapshotScenario(fakeHost({ idleMiB: null }))).verdict).toBe("FAIL");
    expect((await secondTabSameSnapshotScenario(fakeHost({ polls: 1 }))).violations.join()).toContain("idle polling");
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
    expect(V2_SCENARIOS.map(([n]) => n)).not.toContain("concurrent-tabs");
    for (const [name, run] of V2_SCENARIOS) {
      const r = await run(fakeHost());
      expect(r.scenario).toBe(name);
      expect(r).toMatchObject({ verdict: "PASS", violations: [] });
    }
  });
});
