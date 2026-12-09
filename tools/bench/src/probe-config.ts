/** Shape of config.json written next to the probe extension by the runner (read by the probe service worker). */
export interface ProbeConfig {
  readonly port: number;
  readonly mode: "control" | "control_keepalive" | "normal" | "keepalive" | "close_during" | "cancel";
  readonly cycles: number;
}
