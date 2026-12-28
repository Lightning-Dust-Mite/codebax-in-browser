// Options-page job panel (CIB-227, ADR-0011 addendum): shows the current index job and cancels it. This module never names an extension
// global: the one extension call is injected from entrypoints/options/main.ts as `send`, so the bundle holds a single counted call. It
// reads once on load and on Refresh (no timer) and renders every field with textContent. Retry is the existing consent click on a
// github.com page; the panel only says so.

import { type CancelOutcome, type OptionsJob, parseOptionsJobReply } from "./jobWire";

/** One request/response to the service worker; rejects when the worker cannot answer. */
export type JobSend = (message: unknown) => Promise<unknown>;

/** What the last read learned: a job (null: the worker knows none), or that the read failed. */
export type JobRead = { ok: true; job: OptionsJob | null } | { ok: false };

export async function readJob(send: JobSend): Promise<JobRead> {
  try {
    const reply = parseOptionsJobReply(await send({ kind: "optionsJob", v: 1 }));
    return reply?.ok && "job" in reply ? { ok: true, job: reply.job } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** Asks the worker to stop the current job; `undefined` when it could not be asked. The caller re-reads the job afterwards. */
export async function cancelJob(send: JobSend): Promise<CancelOutcome | undefined> {
  try {
    const reply = parseOptionsJobReply(await send({ kind: "optionsJobCancel", v: 1 }));
    return reply?.ok && "outcome" in reply ? reply.outcome : undefined;
  } catch {
    return undefined;
  }
}

/** True only for a successful read that says `indexing`. Advisory: it is as old as the last read. */
export const isIndexing = (read: JobRead | undefined): boolean => read?.ok === true && read.job?.state === "indexing";

/** Fixed labels for the worker's machine reasons; any other code is shown as its own text. */
const REASON_LABELS: Readonly<Record<string, string>> = {
  "internal-error": "an internal error",
  "not-stored": "the index could not be saved",
  unavailable: "the repository could not be fetched or analysed",
  "rate-limited": "GitHub rate limit",
  "http-error": "GitHub returned an error",
  "extract-timeout": "unpacking took too long",
  "too-large": "the repository is too large",
};

const RETRY_STATES = ["failed", "stale", "interrupted"];

export const RETRY_TEXT =
  "To retry, open a file of the repository on github.com and click the index consent again. This page does not start jobs.";
export const CLEAR_HINT = "Cancel the running job first: clearing is disabled while it runs.";

/** The one line of progress, or null. Never a percentage; a count without a total is shown as a count. */
export function progressText(job: OptionsJob): string | null {
  if (job.unit === "none") return null;
  if (job.done !== undefined && job.total !== undefined) return `${job.done} of ${job.total} ${job.unit}`;
  if (job.done !== undefined) return `${job.done} ${job.unit}`;
  if (job.total !== undefined) return `${job.total} ${job.unit} in total`;
  return null;
}

/** Lines the panel shows for a read; also the text a test asserts. */
export function jobLines(read: JobRead | undefined): string[] {
  if (read === undefined) return ["Index job: reading…"];
  const job: OptionsJob = read.ok
    ? (read.job ?? { state: "unknown", unit: "none" })
    : { state: "unknown", unit: "none" };
  const lines = [`State: ${job.state}`];
  if (job.unit !== "none") lines.push(`Unit: ${job.unit}`);
  const progress = progressText(job);
  if (progress !== null) lines.push(`Progress: ${progress}`);
  if (job.reason !== undefined) lines.push(`Reason: ${REASON_LABELS[job.reason] ?? job.reason}`);
  if (!read.ok) lines.push("The job could not be read from the background worker.");
  if (RETRY_STATES.includes(job.state) || !read.ok) lines.push(RETRY_TEXT);
  return lines;
}

/** The panel node; Cancel only while the job is indexing. Every string is placed with textContent. */
export function jobPanel(doc: Document, read: JobRead | undefined, onCancel: () => void, busy: boolean): HTMLElement {
  const section = doc.createElement("section");
  const h = doc.createElement("h2");
  h.textContent = "Index job";
  section.append(h);
  for (const line of jobLines(read)) {
    const p = doc.createElement("p");
    p.textContent = line;
    section.append(p);
  }
  if (isIndexing(read)) {
    const b = doc.createElement("button");
    b.type = "button";
    b.textContent = "Cancel job";
    b.disabled = busy;
    b.addEventListener("click", onCancel);
    const hint = doc.createElement("p");
    hint.textContent = CLEAR_HINT;
    section.append(b, hint);
  }
  return section;
}
