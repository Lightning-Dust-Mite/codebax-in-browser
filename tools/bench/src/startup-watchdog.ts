export const STARTUP_TIMEOUT_MS = 60_000;

export function startupFailureReason(ms: number): string {
  return `probe extension never reported "installed" within ${ms} ms: the browser did not load it (branded Chrome 137+ ignores --load-extension; use Chrome for Testing or Chromium)`;
}

export interface StartupGate {
  /** Call from the collector's `installed` handler (the probe's first event: sw.ts reports it before arming any alarm). */
  onInstalled(): void;
  /** Cancels the deadline. */
  disarm(): void;
}

/** Aborts the run when the probe has not reported `installed` within STARTUP_TIMEOUT_MS. */
export function createStartupGate(
  abort: (reason: string) => void,
  schedule: (fn: () => void, ms: number) => NodeJS.Timeout = setTimeout,
  ms: number = STARTUP_TIMEOUT_MS,
): StartupGate {
  let installed = false;
  const t = schedule(() => {
    if (!installed) abort(startupFailureReason(ms));
  }, ms);
  return {
    onInstalled: () => {
      installed = true;
    },
    disarm: () => clearTimeout(t),
  };
}
