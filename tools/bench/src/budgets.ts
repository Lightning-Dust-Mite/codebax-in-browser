/** Accepted resource-lifecycle budgets for the V2 offscreen analyzer. Single source for scenarios and their tests. */
export const BUDGETS = {
  /** Idle footprint per tab, in MiB (the harness reads macOS `footprint`, whose MB is treated as MiB here). */
  idleMiBPerTab: 30,
  /** Time from a cancel/close request to the worker acknowledging it. */
  cancelAckMs: 250,
  /** Time from the last consumer going away to the offscreen document being released. */
  releaseMs: 30_000,
  /** Idle polling is forbidden: no timer-driven requests while idle. */
  idlePolls: 0,
  /** Telemetry is forbidden: no analytics/beacon requests of any kind. */
  telemetryRequests: 0,
} as const;

/** Navigation cycles required by the V2 reclamation scenario. */
export const NAV_CYCLES = 100;
