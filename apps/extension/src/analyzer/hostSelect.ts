// Analyzer-host selection by runtime probe (CIB-106, ADR-0008 section 12). Chromium has `offscreen` and `runtime.getContexts`; a
// browser without both gets `none`, and the analyzer path then fails closed (`unavailable: no-host`) instead of throwing mid-job.
// The probe reads two members and calls nothing: no network, no side effect, no listener.

import { type ChromeOffscreenLike, chromeOffscreenApi, type OffscreenApi } from "./offscreenLifecycle";

export type HostChoice = { kind: "offscreen"; api: OffscreenApi } | { kind: "none" };

/** The namespace shape probed: the browser global or an injected stand-in. */
export type HostProbeGlobals = { offscreen?: unknown; runtime?: { getContexts?: unknown } };

const hasFunction = (o: unknown, name: string): boolean =>
  typeof o === "object" && o !== null && typeof (o as Record<string, unknown>)[name] === "function";

export function selectAnalyzerHost(g: HostProbeGlobals): HostChoice {
  if (!hasFunction(g.offscreen, "createDocument") || !hasFunction(g.runtime, "getContexts")) return { kind: "none" };
  return { kind: "offscreen", api: chromeOffscreenApi(g as unknown as ChromeOffscreenLike) };
}
