// Options-page cache diagnostics (CIB-230 first cut, ADR-0011 addendum): read-only counters of the service worker plus one explicit
// "Reset counters" action. Like jobPanel.ts it never names an extension global; the one extension call is the injected `send` of
// entrypoints/options/main.ts. Read on load and on Refresh (no timer); every string is placed with textContent.

import type { JobSend } from "./jobPanel";
import { type CacheStatsView, parseOptionsJobReply } from "./jobWire";

/** The last read: counters, or a failed read (worker could not answer, or answered something that is not the reply shape). */
export type StatsRead = { ok: true; stats: CacheStatsView } | { ok: false };

async function ask(send: JobSend, kind: "optionsStats" | "optionsStatsReset"): Promise<StatsRead> {
  try {
    const reply = parseOptionsJobReply(await send({ kind, v: 1 }));
    return reply?.ok && "stats" in reply ? { ok: true, stats: reply.stats } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export const readStats = (send: JobSend): Promise<StatsRead> => ask(send, "optionsStats");
/** Zeroes the worker's counters (never stored data) and returns the zeroed read. */
export const resetStats = (send: JobSend): Promise<StatsRead> => ask(send, "optionsStatsReset");

/** Same labels as the job panel for the worker's machine reasons; any other code is shown as its own text. */
const FAILURE_LABELS: Readonly<Record<string, string>> = {
  "internal-error": "an internal error",
  "not-stored": "the index could not be saved",
  unavailable: "the repository could not be fetched or analysed",
  "rate-limited": "GitHub rate limit",
  "http-error": "GitHub returned an error",
  "extract-timeout": "unpacking took too long",
  "too-large": "the repository is too large",
};

export const WINDOW_TEXT =
  "Counts cover the time since the background worker last started (the browser may restart it at any time, which resets them). Nothing here is stored or sent.";
export const NO_SAMPLES = "no samples";

/** Hits over hits plus misses, or "no samples" when nothing consulted the cache (never 0% or NaN). */
export function hitRateText(s: CacheStatsView): string {
  const total = s.hits + s.misses;
  return total === 0 ? NO_SAMPLES : `${((s.hits / total) * 100).toFixed(1)}%`;
}

const formatMs = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Lines the panel shows; also the text a test asserts. `usage` is the page's own store read (already shown above the panel). */
export function statsLines(read: StatsRead | undefined, usage: string): string[] {
  if (read === undefined) return ["Cache diagnostics: reading…"];
  if (!read.ok) return ["The counters could not be read from the background worker.", `Storage used: ${usage}`];
  const s = read.stats;
  const lines = [
    `Cache hits: ${s.hits}`,
    `Cache misses: ${s.misses}`,
    `Hit rate: ${hitRateText(s)}`,
    `Evictions: ${s.evictions}`,
  ];
  if (s.lastBuildMs !== null) lines.push(`Last build: ${formatMs(s.lastBuildMs)}`);
  else if (s.lastFailure !== null) lines.push(`Last build failed: ${FAILURE_LABELS[s.lastFailure] ?? s.lastFailure}`);
  else lines.push("Last build: none since the worker started");
  lines.push(`Storage used: ${usage}`, WINDOW_TEXT);
  return lines;
}

export function statsPanel(
  doc: Document,
  read: StatsRead | undefined,
  usage: string,
  onReset: () => void,
  busy: boolean,
): HTMLElement {
  const section = doc.createElement("section");
  const h = doc.createElement("h2");
  h.textContent = "Cache diagnostics";
  section.append(h);
  for (const line of statsLines(read, usage)) {
    const p = doc.createElement("p");
    p.textContent = line;
    section.append(p);
  }
  if (read?.ok === true) {
    const b = doc.createElement("button");
    b.type = "button";
    b.textContent = "Reset counters";
    b.disabled = busy;
    b.addEventListener("click", onReset);
    section.append(b);
  }
  return section;
}
