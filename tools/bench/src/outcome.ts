import type { MeasurementV1 } from "./schema.js";

export interface OutcomeInputs {
  /** The collector saw the probe's `finished` event. */
  readonly finished: boolean;
  /** The runner was interrupted (SIGINT/SIGTERM) or the browser exited early. */
  readonly abortReason: string | undefined;
  readonly handlerErrors: readonly { name: string; error: unknown }[];
  readonly sampleErrors: readonly string[];
  readonly cleanupFailures: number;
}

export interface Outcome {
  readonly outcome: MeasurementV1["outcome"];
  readonly error?: string;
  readonly exitCode: 0 | 1;
}

/** One place that decides the result, so an abort or error can never be overwritten by "complete". Errors win over timeout. */
export function computeOutcome(i: OutcomeInputs): Outcome {
  if (i.abortReason !== undefined) return { outcome: "error", error: i.abortReason, exitCode: 1 };
  if (i.handlerErrors.length > 0) {
    return {
      outcome: "error",
      error: `${i.handlerErrors.length} collector handler error(s): ${String(i.handlerErrors[0]?.error)}`,
      exitCode: 1,
    };
  }
  if (i.sampleErrors.length > 0)
    return { outcome: "error", error: `${i.sampleErrors.length} sampling error(s): ${i.sampleErrors[0]}`, exitCode: 1 };
  if (!i.finished) return { outcome: "timeout", exitCode: 1 };
  return { outcome: "complete", exitCode: i.cleanupFailures === 0 ? 0 : 1 };
}
