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
  /** Starts an analysis for `key`; a repeated key in the same tab must coalesce onto the running one. */
  startAnalysis(tab: TabId, key: string): Promise<{ readonly analysisId: string; readonly coalesced: boolean }>;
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
}

const result = (scenario: string, violations: string[]): ScenarioResult => ({
  scenario,
  verdict: violations.length === 0 ? "PASS" : "FAIL",
  violations,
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
  let telemetry = 0;
  for (const r of requests) {
    if (isTelemetry(r.url)) {
      telemetry += 1;
      out.push(`telemetry request: ${r.url}`);
    } else if (!isAllowedRequest(r.url)) out.push(`external request: ${r.url}`);
  }
  if (telemetry > BUDGETS.telemetryRequests)
    out.push(`telemetry requests ${telemetry} exceed ${BUDGETS.telemetryRequests}`);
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

/** N tabs analysing at once: one isolated offscreen document each, all released, each within its own idle budget. */
export async function concurrentTabsScenario(host: ScenarioHost, tabs = 3): Promise<ScenarioResult> {
  const v: string[] = [];
  const ids: TabId[] = [];
  for (let i = 0; i < tabs; i++) ids.push(await host.openTab());
  const analyses = new Set<string>();
  for (const t of ids) analyses.add((await host.startAnalysis(t, "shared-key")).analysisId);
  if (analyses.size !== tabs) v.push(`tabs shared analyses: ${analyses.size} distinct for ${tabs} tabs`);
  if (host.offscreenCount() !== tabs) v.push(`expected ${tabs} offscreen documents, saw ${host.offscreenCount()}`);
  for (const t of ids) v.push(...checkIdleBudget(`tab ${t}`, await host.idleMiB(t)));
  for (const t of ids) {
    await host.closeTab(t);
    v.push(...(await checkReleased(host, t, `tab ${t}`)));
  }
  if (host.offscreenCount() !== 0) v.push(`${host.offscreenCount()} offscreen document(s) left after closing all tabs`);
  v.push(...checkNoPolling(host));
  return result("concurrent-tabs", v);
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
  ["concurrent-tabs", (h) => concurrentTabsScenario(h)],
  ["duplicate-analysis", duplicateAnalysisScenario],
  ["network-isolation", networkIsolationScenario],
  ["close-during-init", closeDuringInitScenario],
  ["idle-budget", idleBudgetScenario],
];
