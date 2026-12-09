import { BUDGETS, NAV_CYCLES } from "./budgets.js";

export type TabId = number;

export interface NetworkRequest {
  readonly url: string;
}

/** Everything a scenario needs from the browser, injected so the logic runs against fakes in hosted CI. */
export interface ScenarioHost {
  openTab(): Promise<TabId>;
  closeTab(tab: TabId): Promise<void>;
  navigate(tab: TabId): Promise<void>;
  /**
   * Starts an analysis for `key`. A repeated key in the same tab must coalesce onto the running one. A second tab asking for a key
   * that is already running may coalesce onto it (`coalesced`) or be refused (`refused: "busy"`, no analysis started, `analysisId` empty);
   * both are accepted by the second-tab scenario (ADR-0002 decision 4; the product choice is founder decision item 18).
   */
  startAnalysis(
    tab: TabId,
    key: string,
  ): Promise<{ readonly analysisId: string; readonly coalesced: boolean; readonly refused?: "busy" }>;
  /** Analyzer runs actually started since the scenario began (a coalesced or refused request starts none). */
  analysisRuns(): number;
  /** Analyses cancelled (not finished normally) since the scenario began; a normal completion does not count. */
  cancelledAnalyses(): number;
  /** Closes the tab while its offscreen document is still initialising; returns the worker's cancel-ack latency. */
  closeDuringInit(tab: TabId): Promise<{ readonly ackMs: number }>;
  /** Waits for the offscreen document of `tab` to be released; ms taken, or null if it never was within `limitMs`. */
  awaitReleased(tab: TabId, limitMs: number): Promise<number | null>;
  /** Idle footprint of `tab` in MiB, or null when the sample is unreliable (never read as zero). */
  idleMiB(tab: TabId): Promise<number | null>;
  offscreenCount(): number;
  /** Timer-driven requests observed while idle since the scenario began. */
  idlePollCount(): number;
  /** Every network request observed since the scenario began. */
  networkRequests(): readonly NetworkRequest[];
}

export type Verdict = "PASS" | "FAIL";

export interface ScenarioResult {
  readonly scenario: string;
  readonly verdict: Verdict;
  readonly violations: readonly string[];
  /** Observations that are not violations (for example which accepted behaviour the second tab got). */
  readonly notes?: readonly string[];
}

const result = (scenario: string, violations: string[], notes?: string[]): ScenarioResult => ({
  scenario,
  verdict: violations.length === 0 ? "PASS" : "FAIL",
  violations,
  ...(notes === undefined ? {} : { notes }),
});

/** Pure budget check: an unreliable (null) reading is a violation, never zero. */
export function checkIdleBudget(label: string, mib: number | null, budget = BUDGETS.idleMiBPerTab): string[] {
  if (mib === null || !Number.isFinite(mib) || mib < 0) return [`${label}: idle footprint unreliable`];
  return mib > budget ? [`${label}: idle ${mib} MiB exceeds ${budget} MiB`] : [];
}

async function checkReleased(host: ScenarioHost, tab: TabId, label: string): Promise<string[]> {
  const ms = await host.awaitReleased(tab, BUDGETS.releaseMs);
  if (ms === null) return [`${label}: not released within ${BUDGETS.releaseMs} ms`];
  return ms > BUDGETS.releaseMs ? [`${label}: release ${ms} ms exceeds ${BUDGETS.releaseMs} ms`] : [];
}

const checkNoPolling = (host: ScenarioHost): string[] =>
  host.idlePollCount() > BUDGETS.idlePolls ? [`idle polling observed: ${host.idlePollCount()} request(s)`] : [];

/** A request is allowed only when it stays inside the extension package; anything else is network egress. */
export function isAllowedRequest(url: string): boolean {
  return url.startsWith("chrome-extension://") || url.startsWith("blob:") || url.startsWith("data:");
}

const TELEMETRY = /(telemetry|analytics|beacon|sentry|segment|mixpanel|posthog|gtag|collect)/i;

/** Telemetry is judged on external requests only: in-package URLs (e.g. a bundled segment.js) are not egress. */
const isTelemetry = (url: string): boolean => !isAllowedRequest(url) && TELEMETRY.test(url);

export function checkNetworkIsolation(requests: readonly NetworkRequest[]): string[] {
  if (requests.length === 0) return ["no network observations (observer inactive)"];
  const out: string[] = [];
  let telemetry = 0; // budget is zero: every telemetry request is over it
  for (const r of requests) {
    if (isTelemetry(r.url)) {
      telemetry += 1;
      if (telemetry > BUDGETS.telemetryRequests) out.push(`telemetry request: ${r.url}`);
    } else if (!isAllowedRequest(r.url)) out.push(`external request: ${r.url}`);
  }
  return out;
}

/** 100 navigate-away cycles: every cycle must release the offscreen document and return to the idle budget. */
export async function navCyclesScenario(host: ScenarioHost, cycles = NAV_CYCLES): Promise<ScenarioResult> {
  const v: string[] = [];
  const tab = await host.openTab();
  for (let i = 1; i <= cycles; i++) {
    await host.startAnalysis(tab, `doc-${i}`);
    await host.navigate(tab);
    v.push(...(await checkReleased(host, tab, `cycle ${i}`)));
    if (host.offscreenCount() !== 0) v.push(`cycle ${i}: ${host.offscreenCount()} offscreen document(s) left`);
    v.push(...checkIdleBudget(`cycle ${i}`, await host.idleMiB(tab)));
  }
  await host.closeTab(tab);
  v.push(...checkNoPolling(host));
  return result("nav-cycles", v);
}

/**
 * Second tab, same snapshot (ADR-0002 decision 4: one job per machine, deduped by key). The second request must not start a second analysis:
 * it is either coalesced onto the first or refused as busy, and the scenario records which (it does not decide founder decision item 18).
 * There is never more than one offscreen document. Closing the second tab must not cancel the first tab's analysis (a regression guard:
 * trivially true while the second tab owns nothing; a normal completion of tab 1's analysis is not a cancellation, so the host fixture need not keep it running). The per-tab 30 MiB idle budget is judged for both tabs; the 2 MiB per additional tab
 * budget is NOT judged here: it is meaningful only if tab 2 is attached to or served by the analysis.
 */
export async function secondTabSameSnapshotScenario(host: ScenarioHost): Promise<ScenarioResult> {
  const v: string[] = [];
  const notes: string[] = [
    "2 MiB per additional same-snapshot tab: not judged (needs attach or serve-after-completion behaviour)",
  ];
  const tab1 = await host.openTab();
  const first = await host.startAnalysis(tab1, "snapshot-K");
  if (first.coalesced || first.refused !== undefined) v.push("first request must start the analysis");
  const tab2 = await host.openTab();
  const second = await host.startAnalysis(tab2, "snapshot-K");
  if (second.refused === "busy") notes.push("second tab outcome: refused as busy");
  else if (second.coalesced && second.analysisId === first.analysisId) notes.push("second tab outcome: coalesced");
  else v.push("second tab started a second analysis");
  if (host.analysisRuns() !== 1) v.push(`expected 1 analyzer run for the snapshot, saw ${host.analysisRuns()}`);
  if (host.offscreenCount() > 1) v.push(`expected at most 1 offscreen document, saw ${host.offscreenCount()}`);
  v.push(...checkIdleBudget("tab 1", await host.idleMiB(tab1)));
  v.push(...checkIdleBudget("tab 2", await host.idleMiB(tab2)));
  await host.closeTab(tab2);
  if (host.cancelledAnalyses() !== 0) v.push("closing the second tab cancelled the first tab's analysis");
  if (host.offscreenCount() > 1)
    v.push(`expected at most 1 offscreen document after closing tab 2, saw ${host.offscreenCount()}`);
  await host.closeTab(tab1);
  v.push(...(await checkReleased(host, tab1, "tab 1")));
  if (host.offscreenCount() !== 0) v.push(`${host.offscreenCount()} offscreen document(s) left after closing all tabs`);
  v.push(...checkNoPolling(host));
  return result("second-tab-same-snapshot", v, notes);
}

/** The same key requested twice in one tab must coalesce: one analysis, one offscreen document. */
export async function duplicateAnalysisScenario(host: ScenarioHost): Promise<ScenarioResult> {
  const v: string[] = [];
  const tab = await host.openTab();
  const first = await host.startAnalysis(tab, "same");
  const second = await host.startAnalysis(tab, "same");
  if (first.coalesced) v.push("first request must not be reported as coalesced");
  if (!second.coalesced) v.push("duplicate request was not coalesced");
  if (second.analysisId !== first.analysisId) v.push("duplicate request started a second analysis");
  if (host.offscreenCount() !== 1) v.push(`expected 1 offscreen document, saw ${host.offscreenCount()}`);
  await host.closeTab(tab);
  v.push(...(await checkReleased(host, tab, "duplicate analysis")));
  return result("duplicate-analysis", v);
}

/** A full analysis lifecycle must make no external or telemetry requests. */
export async function networkIsolationScenario(host: ScenarioHost): Promise<ScenarioResult> {
  const tab = await host.openTab();
  await host.startAnalysis(tab, "net");
  await host.navigate(tab);
  const v = [...(await checkReleased(host, tab, "network isolation"))];
  v.push(...checkNetworkIsolation(host.networkRequests()));
  v.push(...checkNoPolling(host));
  await host.closeTab(tab);
  return result("network-isolation", v);
}

/** Closing the tab mid-initialisation: cancel must be acknowledged in time and nothing may be left behind. */
export async function closeDuringInitScenario(host: ScenarioHost): Promise<ScenarioResult> {
  const v: string[] = [];
  const tab = await host.openTab();
  await host.startAnalysis(tab, "init");
  const { ackMs } = await host.closeDuringInit(tab);
  if (!Number.isFinite(ackMs) || ackMs < 0) v.push(`cancel ack ${ackMs} ms is not a valid measurement`);
  else if (ackMs > BUDGETS.cancelAckMs) v.push(`cancel ack ${ackMs} ms exceeds ${BUDGETS.cancelAckMs} ms`);
  v.push(...(await checkReleased(host, tab, "close during init")));
  if (host.offscreenCount() !== 0) v.push(`${host.offscreenCount()} offscreen document(s) left`);
  return result("close-during-init", v);
}

/** Idle budget: a tab with an analysis started stays within the per-tab footprint and does not poll. */
export async function idleBudgetScenario(host: ScenarioHost): Promise<ScenarioResult> {
  const tab = await host.openTab();
  await host.startAnalysis(tab, "idle");
  const v = [...checkIdleBudget("idle", await host.idleMiB(tab))];
  v.push(...checkNoPolling(host));
  await host.closeTab(tab);
  return result("idle-budget", v);
}

export const V2_SCENARIOS: ReadonlyArray<readonly [string, (h: ScenarioHost) => Promise<ScenarioResult>]> = [
  ["nav-cycles", (h) => navCyclesScenario(h)],
  ["second-tab-same-snapshot", secondTabSameSnapshotScenario],
  ["duplicate-analysis", duplicateAnalysisScenario],
  ["network-isolation", networkIsolationScenario],
  ["close-during-init", closeDuringInitScenario],
  ["idle-budget", idleBudgetScenario],
];
