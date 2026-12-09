export const STARTUP_TIMEOUT_MS = 60_000;

export function startupFailureReason(ms: number): string {
  return `probe extension never reported "installed" within ${ms} ms: the browser did not load it (branded Chrome 137+ ignores --load-extension; use Chrome for Testing or Chromium)`;
}

/** Aborts the run early when the probe has not reported in; returns a disarm function. */
export function armStartupWatchdog(
  ms: number,
  started: () => boolean,
  abort: (reason: string) => void,
  schedule: (fn: () => void, ms: number) => NodeJS.Timeout = setTimeout,
): () => void {
  const t = schedule(() => {
    if (!started()) abort(startupFailureReason(ms));
  }, ms);
  return () => clearTimeout(t);
}
