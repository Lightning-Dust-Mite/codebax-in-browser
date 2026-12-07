// Minimal indexing progress view (CIB-26 P5; MOCK/UNIT ONLY, NOT wired: nothing imports this file, so no bundle, the lazy chunk included,
// contains it). Developer-preview UI: current state and phase, a Start button (the consent click), a Cancel button, honest text.
// `IndexViewState` is a LOCAL structural copy of the indexing client's state (indexClient.ts, a separate PR) on purpose; nothing is imported.
//
// Honesty rule: a percentage is shown ONLY when `done` and `total` are both valid counts (done <= total, total > 0) AND the caller's
// `percent` equals Math.floor(done * 100 / total); otherwise the percent text is omitted. It is never computed from time.
// Counts are shown only when they are safe non-negative integers (else the phase is named without numbers). Partial coverage,
// unavailable, stale, needs-reload, interrupted and busy states are each stated as such. `fixture` is a REQUIRED boolean (mount option and
// state): the label is hidden only when both are exactly `false`; true, any other value, or a missing value (a JS caller ignoring the type)
// FAILS TOWARD SHOWING the PREBUILT FIXTURE PREVIEW label.
//
// All text is set with textContent (hostile strings are inert). No timers, observers or storage. A throw in a callback is swallowed.
// Cancel is enabled while running, starting and when a cancel is unconfirmed; disabled only in plain cancelling (a request is in flight).
// Exactly the listeners added in mount (three clicks and the Escape keydown) are removed in destroy; render after destroy is a no-op. The status node is a SIBLING
// of the aria-busy region (a live region inside a busy region is not announced) and is updated only when status or phase changes,
// never for a count, so a poll every 500 ms does not flood a screen reader.

import { ACTIVE } from "./indexClient";
import { CARD, SR } from "./surface";

export type IndexViewState = {
  status: string;
  phase?: string;
  done?: number;
  total?: number;
  percent?: number;
  partial?: boolean;
  cancelUnconfirmed?: boolean;
  fixture: boolean;
};

export type IndexProgressOptions = {
  onStart: () => void;
  onCancel: () => void;
  /** The user dismissed a finished view (Dismiss or Escape); the owner removes it. */
  onDismiss: () => void;
  label?: string;
  /** Required: whether the view shows a preview built on prebuilt fixtures (no default, so it cannot be forgotten). */
  fixture: boolean;
};

export type IndexProgress = { render(state: IndexViewState): void; destroy(): void };

export const FIXTURE_LABEL = "PREBUILT FIXTURE PREVIEW";
const DEFAULT_LABEL = "Code indexing";
const CSS = `${CARD}${SR}p{margin:0 0 4px}`;

const STATIC: Record<string, string> = {
  idle: "This version is not indexed yet.",
  starting: "Starting indexing",
  cancelling: "Cancelling indexing",
  cancelled: "Indexing was cancelled.",
  failed: "Indexing failed.",
  interrupted: "Indexing was interrupted. It can be started again.",
  busy: "Another indexing job is already running.",
  stale: "These results are for another version of this page.",
  "needs-reload": "This page is out of date. Reload it to index.",
  unavailable: "Indexing isn't available right now.",
};
const STARTABLE = ["idle", "cancelled", "failed", "interrupted", "busy", "unavailable"];

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const bytes = (n: number): string => {
  if (n < 1000) return `${n} B`;
  let v = n / 1e3;
  for (const u of ["KB", "MB"]) {
    if (v < 999.95) return `${v.toFixed(1)} ${u}`;
    v /= 1e3;
  }
  return `${v.toFixed(1)} GB`;
};

type Raw = Record<string, unknown>;

function running(s: Raw): { text: string; key: string } {
  const done = isCount(s.done) ? s.done : undefined;
  const total = isCount(s.total) && (done === undefined || done <= s.total) ? s.total : undefined;
  const pct =
    done !== undefined && total !== undefined && total > 0 && s.percent === Math.floor((done * 100) / total)
      ? ` (${s.percent}%)`
      : "";
  const phase = typeof s.phase === "string" ? s.phase : "";
  if (phase === "downloading") {
    const t =
      done === undefined
        ? "Downloading"
        : `Downloading ${bytes(done)}${total === undefined ? "" : ` of ${bytes(total)}`}`;
    return { text: t + pct, key: phase };
  }
  if (phase === "extracting")
    return { text: (done === undefined ? "Extracting" : `Extracting ${done} entries`) + pct, key: phase };
  if (phase === "indexing") {
    const t =
      done === undefined
        ? "Indexing"
        : total === undefined
          ? `Indexing ${done} files`
          : `Indexing ${done} of ${total} files`;
    return { text: t + pct, key: phase };
  }
  if (phase === "python") return { text: "Indexing Python files", key: phase };
  return { text: "Indexing", key: "" };
}

function describe(s: Raw): { text: string; key: string; status: string } {
  const status =
    typeof s.status === "string" &&
    (Object.hasOwn(STATIC, s.status) || s.status === "running" || s.status === "completed")
      ? s.status
      : "unavailable";
  if (status === "running") return { ...running(s), status };
  if (status === "completed")
    return {
      text: s.partial === true ? "Partial index: definitions are shown only where verified." : "Indexing complete",
      key: status,
      status,
    };
  const base = STATIC[status] as string;
  const text =
    status === "cancelling" && s.cancelUnconfirmed === true
      ? "Still cancelling. This is taking longer than expected."
      : base;
  return { text, key: `${status}${text === base ? "" : "!"}`, status };
}

/** The view itself, as the page gets it: no preview label. `region` is returned only so the preview wrapper below can prepend its label. */
export function mountIndexView(
  parent: Node,
  opts: Omit<IndexProgressOptions, "fixture">,
): { render(state: Omit<IndexViewState, "fixture">): void; destroy(): void; region: HTMLElement } {
  const doc = parent.ownerDocument ?? (parent as Document);
  const make = (tag: string, text?: string): HTMLElement => {
    const e = doc.createElement(tag);
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const host = make("div");
  const root = host.attachShadow({ mode: "open" });
  const live = make("div");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("aria-atomic", "true");
  live.className = "sr";
  const region = make("div");
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", typeof opts.label === "string" && opts.label !== "" ? opts.label : DEFAULT_LABEL);
  region.setAttribute("aria-busy", "false");
  const text = make("p");
  const start = make("button", "Start indexing") as HTMLButtonElement;
  const cancel = make("button", "Cancel") as HTMLButtonElement;
  const dismiss = make("button", "Dismiss") as HTMLButtonElement;
  for (const b of [start, cancel, dismiss]) {
    b.type = "button";
    b.hidden = true;
  }
  region.append(text, start, cancel, dismiss);
  root.append(make("style", CSS), live, region);
  parent.appendChild(host);

  // Start and Cancel act only on a trusted click (the user's own, or a keyboard activation of the native button): a page script that
  // reaches this open root and calls `button.click()` or dispatches a click gets isTrusted false and starts or cancels nothing.
  const call = (fn: () => void) => (event: Event) => {
    if (event.isTrusted !== true) return;
    try {
      fn();
    } catch {
      // a throwing callback must not break the view
    }
  };
  const onStart = call(() => opts.onStart());
  const onCancel = call(() => opts.onCancel());
  const onDismiss = call(() => opts.onDismiss());
  // Escape, like Dismiss, only on a finished view; it is never prevented, so the page keeps its own Escape.
  const onKey = (e: Event) => {
    const k = e as KeyboardEvent;
    if (
      k.key === "Escape" &&
      !(k.repeat || k.shiftKey || k.ctrlKey || k.altKey || k.metaKey || k.isComposing) &&
      !dismiss.hidden
    )
      onDismiss(e);
  };
  start.addEventListener("click", onStart);
  cancel.addEventListener("click", onCancel);
  dismiss.addEventListener("click", onDismiss);
  doc.addEventListener("keydown", onKey);

  let destroyed = false;
  let lastKey: string | null = null;
  return {
    region,
    render(state) {
      if (destroyed) return;
      // Fields are read once, inside a try: a throwing getter shows the unavailable text, never an exception.
      let s: Raw = { status: "" };
      try {
        if (typeof state === "object" && state !== null) {
          const o = state as Raw;
          s = {
            status: o.status,
            phase: o.phase,
            done: o.done,
            total: o.total,
            percent: o.percent,
            partial: o.partial,
            cancelUnconfirmed: o.cancelUnconfirmed,
          };
        }
      } catch {
        s = { status: "" };
      }
      const d = describe(s);
      text.textContent = d.text;
      region.setAttribute("aria-busy", d.status === "running" || d.status === "starting" ? "true" : "false");
      start.hidden = !STARTABLE.includes(d.status);
      start.textContent = d.status === "idle" ? "Start indexing" : "Try again";
      cancel.hidden = !ACTIVE.includes(d.status);
      // A finished view can go; a running job stays, and so does `unavailable`, which may still hold a job that Dismiss would cancel.
      dismiss.hidden = d.status === "unavailable" || ACTIVE.includes(d.status);
      // Cancel rule (matches the client): enabled while running, while starting (the client sends the cancel when the job id arrives) and
      // when a cancel is unconfirmed (it can be retried); disabled only in plain `cancelling`, where a request is already in flight.
      cancel.disabled = !(
        d.status === "running" ||
        d.status === "starting" ||
        (d.status === "cancelling" && s.cancelUnconfirmed === true)
      );
      if (d.key !== lastKey) {
        lastKey = d.key;
        live.textContent = d.text;
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      start.removeEventListener("click", onStart);
      cancel.removeEventListener("click", onCancel);
      dismiss.removeEventListener("click", onDismiss);
      doc.removeEventListener("keydown", onKey);
      host.remove();
    },
  };
}

/**
 * The developer-preview mount (tools/fixture-preview and the unit tests): the same view plus the FIXTURE label, which is hidden only
 * when the mount option and the state field are both exactly `false` (a missing or odd value FAILS TOWARD SHOWING it). The page never
 * imports this, so neither the label nor this wrapper is in the lazy chunk.
 */
export function mountIndexProgress(parent: Node, opts: IndexProgressOptions): IndexProgress {
  const view = mountIndexView(parent, opts);
  const label = (view.region.ownerDocument ?? document).createElement("p");
  label.textContent = FIXTURE_LABEL;
  label.style.fontWeight = "bold"; // here, not in the shared CSS: the page's chunk never carries the preview label
  view.region.prepend(label);
  return {
    render(state) {
      let real = false;
      try {
        real = opts.fixture === false && (state as Raw).fixture === false;
      } catch {
        // a throwing getter shows the label
      }
      label.hidden = real;
      view.render(state);
    },
    destroy: view.destroy,
  };
}
