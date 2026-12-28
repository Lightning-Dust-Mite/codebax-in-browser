import { MAX_BUDGET_BYTES, MIN_BUDGET_BYTES, parseBudgetMiB } from "../store/budgetSetting";
import type { StoreEntry } from "../store/shardStore";
import { cancelJob, isIndexing, type JobRead, type JobSend, jobPanel, readJob } from "./jobPanel";
import { readStats, resetStats, type StatsRead, statsPanel } from "./statsPanel";

// Index storage page (ADR-0011, CIB-33): lists the snapshots in the local shard store and lets the user clear one repository or
// everything. The page runs in the extension origin and opens the store directly (IndexedDB is shared with the service worker): no
// network, no timer. Its one message (CIB-227, ADR-0011 addendum; supersedes the earlier "no message") is the job panel's read and cancel
// of the current index job, through the injected `job.send`, read on load and on Refresh only. It lists with `includePartial` (ADR-0007 A3): a partial entry is stored data of the user, so it is shown
// (labelled `· partial`), counted in the usage total and cleared like any other. Every string is placed with textContent, so a hostile repository, sha or analyzer string in a stored
// record is only ever text. Destructive "clear all" needs a second, in-page confirmation (no browser dialog).

/** The slice of the shard store this page uses. */
export type OptionsStore = {
  list(options?: { includePartial?: boolean }): Promise<StoreEntry[]>;
  deleteRepository(repoId: number): Promise<number>;
  deleteAll(): Promise<void>;
  close(): void;
};

/** The user's cache limit (CIB-42). `enforce` evicts least recently used snapshots down to a new, lower limit right away. */
export type LimitControl = {
  get(): Promise<number>;
  set(bytes: number): Promise<boolean>;
  reset(): Promise<void>;
  enforce(bytes: number): Promise<void>;
};

export type OptionsDeps = {
  /** Opens the store; called once per load or action, and the handle is closed right after, so a later schema upgrade is never blocked. */
  openStore: () => Promise<OptionsStore>;
  /** Aggregate budget shown next to the total (the store's policy default). With `limit`, the saved limit replaces it once loaded. */
  budgetBytes: number;
  /** When present, the page shows the limit as an editable setting. */
  limit?: LimitControl;
  /** When present, the page shows the current index job (jobPanel.ts) and `send` carries its one request to the service worker. */
  job?: { send: JobSend };
};

/** Typed failure shown to the user. The raw error is never rendered: only these fixed messages. */
export type OptionsFailure = "open-failed" | "read-failed" | "clear-failed" | "limit-invalid" | "limit-failed";

export const FAILURE_MESSAGES: Readonly<Record<OptionsFailure, string>> = {
  "open-failed": "The local index store could not be opened. Nothing was changed.",
  "read-failed": "The stored snapshots could not be read. Nothing was changed.",
  "clear-failed": "Clearing failed. Some snapshots may still be stored; the list below is what is stored now.",
  "limit-invalid": `Enter a size from ${MIN_BUDGET_BYTES / 1048576} to ${MAX_BUDGET_BYTES / 1048576} MiB. The limit was not changed.`,
  "limit-failed": "The limit could not be saved or applied. Check the list below for what is stored now.",
};

export type OptionsController = {
  /** Resolves when no load or action is in flight (tests and callers that must wait for the page to settle). */
  idle(): Promise<void>;
};

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

/** Human size with binary units: 0 B, 1023 B, 1.5 KiB, 12.0 MiB. Negative or non-finite input reads as 0 B. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  let v = n;
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return i === 0 ? `${Math.round(v)} B` : `${v.toFixed(1)} ${UNITS[i]}`;
}

/** The first 7 characters, the usual short commit form. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** Bounds displayed stored strings so a huge hostile value cannot flood the page. */
export function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Groups entries by numeric repository id, keeping the store's order (most recently used first) for groups and for entries. */
export function groupByRepository(entries: readonly StoreEntry[]): { repoId: number; entries: StoreEntry[] }[] {
  const groups = new Map<number, StoreEntry[]>();
  for (const e of entries) {
    const g = groups.get(e.repoId);
    if (g === undefined) groups.set(e.repoId, [e]);
    else g.push(e);
  }
  return [...groups].map(([repoId, list]) => ({ repoId, entries: list }));
}

/** The language an analyzer id stands for. Only the ids this build can write are named; anything else reads `unknown`, never the raw string. */
export function languageOf(analyzerId: string): "TypeScript" | "Python" | "unknown" {
  if (analyzerId === "codebax-ts") return "TypeScript";
  if (analyzerId === "pyright-codebax") return "Python";
  return "unknown";
}

/** A stored millisecond timestamp as a UTC day (YYYY-MM-DD). A missing, zero or non-finite value reads `unknown`: the page never invents a date. */
export function formatDay(ms: number): string {
  // 253402300799999 is 9999-12-31T23:59:59.999Z: a later date would print in the extended-year form, which is not a day.
  if (!Number.isFinite(ms) || ms <= 0 || ms > 253402300799999) return "unknown";
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "unknown" : d.toISOString().slice(0, 10);
}

/** The snapshot of a repository that was indexed most recently (ties: the one used most recently). Undefined for an empty list. */
export function latestOf(entries: readonly StoreEntry[]): StoreEntry | undefined {
  let best: StoreEntry | undefined;
  for (const e of entries) {
    if (
      best === undefined ||
      e.createdAt > best.createdAt ||
      (e.createdAt === best.createdAt && e.lastUsed > best.lastUsed)
    )
      best = e;
  }
  return best;
}

type State = {
  entries: StoreEntry[];
  failure: OptionsFailure | null;
  confirmingAll: boolean;
  busy: boolean;
  budget: number;
  /** The last read of the index job; advisory, as old as the last load or Refresh. */
  jobRead: JobRead | undefined;
  /** The last read of the worker's cache diagnostics (CIB-230); same age as `jobRead`. */
  statsRead: StatsRead | undefined;
};

type Outcome<T> = { ok: true; value: T } | { ok: false; failure: OptionsFailure };

function closeQuietly(store: OptionsStore): void {
  try {
    store.close();
  } catch {
    // a failing close leaves nothing to recover: the page holds no other reference to the handle
  }
}

async function withStore<T>(
  deps: OptionsDeps,
  failure: OptionsFailure,
  run: (store: OptionsStore) => Promise<T>,
): Promise<Outcome<T>> {
  let store: OptionsStore;
  try {
    store = await deps.openStore();
  } catch {
    return { ok: false, failure: "open-failed" };
  }
  try {
    return { ok: true, value: await run(store) };
  } catch {
    return { ok: false, failure };
  } finally {
    closeQuietly(store);
  }
}

/** Renders the page into `root` and keeps it current. Nothing runs except in response to the first load and to the user's clicks. */
export function renderOptions(root: HTMLElement, deps: OptionsDeps): OptionsController {
  const doc = root.ownerDocument;
  const state: State = {
    entries: [],
    failure: null,
    confirmingAll: false,
    busy: true,
    budget: deps.budgetBytes,
    jobRead: undefined,
    statsRead: undefined,
  };
  let current: Promise<void> = Promise.resolve();

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const button = (label: string, onClick: () => void, disabled = false): HTMLButtonElement => {
    const b = el("button", label);
    b.type = "button";
    b.disabled = disabled || state.busy;
    b.addEventListener("click", onClick);
    return b;
  };

  const totalBytes = (): number => state.entries.reduce((n, e) => n + e.bytes, 0);

  let limitDraft = "";
  const limitForm = (): HTMLElement => {
    const form = el("p");
    const input = el("input");
    input.type = "text";
    input.inputMode = "decimal";
    input.value = limitDraft || String(state.budget / 1048576);
    input.disabled = state.busy;
    input.setAttribute("aria-label", "Cache limit in MiB");
    input.addEventListener("input", () => {
      limitDraft = input.value;
    });
    form.append(
      el("span", "Cache limit (MiB): "),
      input,
      button("Save limit", () => {
        const parsed = parseBudgetMiB(input.value);
        if (!parsed.ok) {
          state.failure = "limit-invalid";
          render();
          return;
        }
        act(() => runLimit((l) => l.set(parsed.bytes).then((ok) => (ok ? parsed.bytes : null))));
      }),
      button("Reset limit", () => {
        act(() =>
          runLimit(async (l) => {
            await l.reset();
            return null;
          }),
        );
      }),
    );
    return form;
  };

  const render = (): void => {
    const groups = groupByRepository(state.entries);
    const children: HTMLElement[] = [el("h1", "RefWing index storage")];
    const total = totalBytes();
    const pct = state.budget > 0 ? Math.min(100, (total / state.budget) * 100) : 0;
    children.push(
      el(
        "p",
        `${state.entries.length} ${state.entries.length === 1 ? "snapshot" : "snapshots"} in ${groups.length} ${groups.length === 1 ? "repository" : "repositories"}: ${formatBytes(total)} of ${formatBytes(state.budget)} (${pct.toFixed(1)}%)`,
      ),
    );
    const meter = el("progress");
    meter.max = 100;
    meter.value = pct;
    children.push(meter);
    children.push(
      el(
        "p",
        "Indexes are built on this device only and are rebuilt on demand. Clearing them frees disk space and sends nothing anywhere.",
      ),
    );
    const { job } = deps;
    if (job !== undefined)
      children.push(
        jobPanel(
          doc,
          state.jobRead,
          () => {
            act(async () => {
              await cancelJob(job.send);
              await loadJob();
            });
          },
          state.busy,
        ),
      );
    if (job !== undefined)
      children.push(
        statsPanel(
          doc,
          state.statsRead,
          `${formatBytes(total)} of ${formatBytes(state.budget)}`,
          () => {
            act(async () => {
              state.statsRead = await resetStats(job.send);
            });
          },
          state.busy,
        ),
      );
    if (deps.limit !== undefined) children.push(limitForm());
    if (state.failure !== null) {
      const alert = el("p", FAILURE_MESSAGES[state.failure]);
      alert.setAttribute("role", "alert");
      children.push(alert);
    }
    // Advisory (CIB-227): the job carries no repository id, so while one runs a clear could race its write. Bound to the last read.
    const indexing = isIndexing(state.jobRead);
    const bar = el("p");
    bar.append(
      button("Refresh", () => {
        act(async () => {
          await load();
          await loadJob();
        });
      }),
    );
    if (state.confirmingAll) {
      const q = el("p", `Clear all ${state.entries.length} stored snapshots? This cannot be undone.`);
      q.setAttribute("role", "alert");
      bar.append(
        q,
        button("Confirm clear all", () => {
          act(() => runClear((s) => s.deleteAll()));
        }),
        button("Cancel", () => {
          state.confirmingAll = false;
          render();
        }),
      );
    } else {
      bar.append(
        button(
          "Clear all",
          () => {
            state.confirmingAll = true;
            render();
          },
          state.entries.length === 0 || indexing,
        ),
      );
    }
    children.push(bar);
    if (!state.busy && state.entries.length === 0 && state.failure === null)
      children.push(el("p", "No indexes are stored."));
    for (const g of groups) {
      const section = el("section");
      const label = `Repository ${g.repoId}`;
      section.append(el("h2", label));
      const latest = latestOf(g.entries);
      if (latest !== undefined) {
        // Freshness against the repository's current tip is not known offline (the page makes no request), so it is not shown.
        section.append(
          el(
            "p",
            `Latest indexed: ${shortSha(latest.key.sha)} · ${languageOf(latest.key.analyzer.id)} · indexed ${formatDay(latest.createdAt)} · last used ${formatDay(latest.lastUsed)}`,
          ),
        );
      }
      const clear = button(
        "Clear this repository",
        () => {
          act(() => runClear((s) => s.deleteRepository(g.repoId).then(() => undefined)));
        },
        indexing,
      );
      clear.setAttribute("aria-label", `Clear ${label}`);
      section.append(clear);
      const list = el("ul");
      for (const e of g.entries) {
        list.append(
          el(
            "li",
            `${shortSha(e.key.sha)} · ${clip(e.key.analyzer.id, 32)} ${clip(e.key.analyzer.version, 32)} · ${e.shardCount} ${e.shardCount === 1 ? "shard" : "shards"} · ${formatBytes(e.bytes)}${e.completeness === "partial" ? " · partial" : ""}`,
          ),
        );
      }
      section.append(list);
      children.push(section);
    }
    root.replaceChildren(...children);
  };

  /** Loads the list. On failure the previous list is dropped (it may be stale) and the typed failure is shown. */
  const load = async (): Promise<void> => {
    const r = await withStore(deps, "read-failed", (s) => s.list({ includePartial: true }));
    if (r.ok) state.entries = r.value;
    else {
      state.entries = [];
      state.failure = r.failure;
    }
  };

  /** Reads the index job and the cache diagnostics once. It never touches `failure`: a failed read is shown by the panel itself. */
  const loadJob = async (): Promise<void> => {
    if (deps.job === undefined) return;
    state.jobRead = await readJob(deps.job.send);
    state.statsRead = await readStats(deps.job.send);
  };

  const runClear = async (op: (s: OptionsStore) => Promise<void>): Promise<void> => {
    const r = await withStore(deps, "clear-failed", op);
    // Always re-read, so the page shows what is really stored; a clear failure stays visible after the reload.
    await load();
    if (!r.ok) state.failure = r.failure;
  };

  /** Saves (or resets) the limit, applies a lower limit by evicting now, then re-reads the limit and the list. */
  const runLimit = async (op: (l: LimitControl) => Promise<number | null>): Promise<void> => {
    const l = deps.limit;
    if (l === undefined) return;
    limitDraft = "";
    try {
      const saved = await op(l);
      const effective = await l.get();
      if (saved !== null && saved !== effective) throw new Error("limit not saved");
      state.budget = effective;
      await l.enforce(effective);
    } catch {
      state.failure = "limit-failed";
    }
    await load();
  };

  /** One user action at a time: clicks while busy are ignored, and the buttons are disabled meanwhile. */
  const act = (work: () => Promise<void>): void => {
    if (state.busy) return;
    state.busy = true;
    state.confirmingAll = false;
    state.failure = null;
    render();
    current = (async () => {
      try {
        await work();
      } finally {
        state.busy = false;
        render();
      }
    })();
  };

  render();
  current = (async () => {
    if (deps.limit !== undefined) {
      try {
        state.budget = await deps.limit.get();
      } catch {
        state.failure = "limit-failed";
      }
    }
    await load();
    await loadJob();
    state.busy = false;
    render();
  })();

  return {
    async idle(): Promise<void> {
      let p: Promise<void>;
      do {
        p = current;
        await p;
      } while (p !== current);
    },
  };
}
