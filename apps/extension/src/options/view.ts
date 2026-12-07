import type { StoreEntry } from "../store/shardStore";

// Index storage page (ADR-0011, CIB-33): lists the snapshots in the local shard store and lets the user clear one repository or
// everything. The page runs in the extension origin and opens the store directly (IndexedDB is shared with the service worker): no
// message, no network, no timer. It lists with `includePartial` (ADR-0007 A3): a partial entry is stored data of the user, so it is shown
// (labelled `· partial`), counted in the usage total and cleared like any other. Every string is placed with textContent, so a hostile repository, sha or analyzer string in a stored
// record is only ever text. Destructive "clear all" needs a second, in-page confirmation (no browser dialog).

/** The slice of the shard store this page uses. */
export type OptionsStore = {
  list(options?: { includePartial?: boolean }): Promise<StoreEntry[]>;
  deleteRepository(repoId: number): Promise<number>;
  deleteAll(): Promise<void>;
  close(): void;
};

export type OptionsDeps = {
  /** Opens the store; called once per load or action, and the handle is closed right after, so a later schema upgrade is never blocked. */
  openStore: () => Promise<OptionsStore>;
  /** Aggregate budget shown next to the total (the store's policy default). */
  budgetBytes: number;
};

/** Typed failure shown to the user. The raw error is never rendered: only these fixed messages. */
export type OptionsFailure = "open-failed" | "read-failed" | "clear-failed";

export const FAILURE_MESSAGES: Readonly<Record<OptionsFailure, string>> = {
  "open-failed": "The local index store could not be opened. Nothing was changed.",
  "read-failed": "The stored snapshots could not be read. Nothing was changed.",
  "clear-failed": "Clearing failed. Some snapshots may still be stored; the list below is what is stored now.",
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

type State = {
  entries: StoreEntry[];
  failure: OptionsFailure | null;
  confirmingAll: boolean;
  busy: boolean;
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
  const state: State = { entries: [], failure: null, confirmingAll: false, busy: true };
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

  const render = (): void => {
    const groups = groupByRepository(state.entries);
    const children: HTMLElement[] = [el("h1", "Codebax index storage")];
    const total = totalBytes();
    const pct = deps.budgetBytes > 0 ? Math.min(100, (total / deps.budgetBytes) * 100) : 0;
    children.push(
      el(
        "p",
        `${state.entries.length} ${state.entries.length === 1 ? "snapshot" : "snapshots"} in ${groups.length} ${groups.length === 1 ? "repository" : "repositories"}: ${formatBytes(total)} of ${formatBytes(deps.budgetBytes)} (${pct.toFixed(1)}%)`,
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
    if (state.failure !== null) {
      const alert = el("p", FAILURE_MESSAGES[state.failure]);
      alert.setAttribute("role", "alert");
      children.push(alert);
    }
    const bar = el("p");
    bar.append(
      button("Refresh", () => {
        act(load);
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
          state.entries.length === 0,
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
      const clear = button("Clear this repository", () => {
        act(() => runClear((s) => s.deleteRepository(g.repoId).then(() => undefined)));
      });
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

  const runClear = async (op: (s: OptionsStore) => Promise<void>): Promise<void> => {
    const r = await withStore(deps, "clear-failed", op);
    // Always re-read, so the page shows what is really stored; a clear failure stays visible after the reload.
    await load();
    if (!r.ok) state.failure = r.failure;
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
    await load();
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
