// CIB-31 real-browser accessibility fixture (never part of the shipped extension). Bundled by a11yReal.mjs into one IIFE and loaded by a
// local fixture page in Chrome for Testing. It mounts the PRODUCTION surface modules (panelHost, staleChip, backChip, notice,
// indexProgressView, navigateToggle) with the shadow roots OPEN where the module allows it, so axe-core (injected by the harness over CDP,
// never imported here) can see inside. Nothing is mocked in the modules; the callbacks only count calls.

import { showBackChip } from "../../apps/extension/src/lazy/backChip";
import { mountIndexView } from "../../apps/extension/src/lazy/indexProgressView";
import { showNavigateToggle } from "../../apps/extension/src/lazy/navigateToggle";
import { showNotice } from "../../apps/extension/src/lazy/notice";
import { mountPanel } from "../../apps/extension/src/lazy/panelHost";
import { createStaleChip } from "../../apps/extension/src/lazy/staleChip";
import type { UsageRow, UsagesResult } from "../../apps/extension/src/lazy/usagesView";

type Handle = { destroy(): void };
const calls = { jump: 0, close: 0, more: 0, actions: [] as string[] };
let current: Handle | null = null;

const rows = (n: number): UsageRow[] =>
  Array.from({ length: n }, (_, i) => ({
    path: i % 2 === 0 ? "src/a.py" : "src/pkg/b.py",
    line: i + 1,
    start: 0,
    end: 2,
  }));
const usages = (
  n: number,
  total: number,
  state: "usages" | "partial" | "none" | "unknown" = "usages",
): UsagesResult => ({
  status: "usages",
  key: "k",
  state,
  total,
  page: 0,
  rows: rows(n),
});

function panel(result: UsagesResult): Handle {
  const opener = document.getElementById("opener") as HTMLElement;
  const parent = document.getElementById("mount") as HTMLElement;
  const p = mountPanel(parent, {
    shadow: "open",
    restoreFocus: opener,
    onJump: () => {
      calls.jump += 1;
    },
    onClose: () => {
      calls.close += 1;
    },
    onMore: () => {
      calls.more += 1;
    },
    onAction: (id) => {
      calls.actions.push(id);
    },
  });
  p.render(result);
  p.focus();
  return p;
}
function menu(actions: { id: string; label: string }[]): Handle {
  const opener = document.getElementById("opener") as HTMLElement;
  const parent = document.getElementById("mount") as HTMLElement;
  const p = mountPanel(parent, {
    shadow: "open",
    restoreFocus: opener,
    onJump: () => {},
    onClose: () => {
      calls.close += 1;
    },
    onMore: () => {},
    onAction: (id) => {
      calls.actions.push(id);
    },
  });
  p.renderMenu("foo", actions);
  p.focus();
  return p;
}
function indexView(state: { status: string; [k: string]: unknown }): Handle {
  const v = mountIndexView(document.getElementById("mount") as HTMLElement, {
    onStart: () => {},
    onCancel: () => {},
    onDismiss: () => {
      calls.close += 1;
    },
  });
  v.render({ ...state, fixture: false } as never);
  return v;
}

const SCENARIOS: Record<string, () => Handle> = {
  "usages:loading": () => panel({ status: "loading" }),
  "usages:3-of-25-show-more": () => panel(usages(3, 25)),
  "usages:20-rows-scroll": () => panel(usages(20, 20)),
  "usages:partial": () => panel(usages(4, 4, "partial")),
  "usages:none": () => panel(usages(0, 0, "none")),
  "usages:unknown": () => panel(usages(0, 0, "unknown")),
  "usages:unavailable": () => panel({ status: "unavailable" }),
  "usages:stale": () => panel({ status: "stale" }),
  "usages:needs-reload": () => panel({ status: "needs-reload" }),
  "usages:unindexed": () => panel({ status: "unindexed" }),
  "usages:unsupported-language": () => panel({ status: "unsupported-language" }),
  "s1-menu:actions": () =>
    menu([
      { id: "def", label: "Go to definition" },
      { id: "use", label: "Find usages" },
    ]),
  "s1-menu:pending": () => menu([]),
  "chip:stale": () => createStaleChip({ parent: document.body, onRefresh: () => {} }),
  "chip:back": () => showBackChip(document.body, "Jumped to definition", () => {}),
  "notice:unindexed-offer": () =>
    showNotice(document.body, {
      kind: "unindexed",
      text: "This version is not indexed yet.",
      offer: { label: "Index this version", run: () => {} },
    }),
  "notice:no-definition": () => showNotice(document.body, { kind: "no-definition", text: "No definition found." }),
  "notice:incomplete": () =>
    showNotice(document.body, { kind: "incomplete", text: "Not found in this version's partial index." }),
  "notice:unavailable": () =>
    showNotice(document.body, { kind: "unavailable", text: "Go to definition is unavailable." }),
  "index:idle": () => indexView({ status: "idle" }),
  "index:running-indexing": () =>
    indexView({ status: "running", phase: "indexing", done: 40, total: 120, percent: 33 }),
  "index:cancelling": () => indexView({ status: "cancelling" }),
  "index:completed": () => indexView({ status: "completed" }),
  "index:completed-partial": () => indexView({ status: "completed", partial: true }),
  "index:failed": () => indexView({ status: "failed" }),
  "control:defects": () => {
    // Deliberate defects (NOT a product surface): proves the four rules are live in this browser. Excluded from the product matrix.
    const d = document.createElement("div");
    d.innerHTML =
      '<p style="color:#cccccc;background:#ffffff">low contrast text (fails AA and AAA)</p>' +
      '<p style="color:#767676;background:#ffffff">mid contrast text (passes AA, fails AAA)</p>' +
      '<button aria-label="a" style="width:10px;height:10px;padding:0;margin:0"></button>' +
      '<button aria-label="b" style="width:10px;height:10px;padding:0;margin:0"></button>' +
      '<div style="height:40px;width:200px;overflow:auto">text one<br>text two<br>text three<br>text four<br>text five<br>text six<br>text seven<br>text eight</div>';
    document.body.append(d);
    return { destroy: () => d.remove() };
  },
  "navigate-toggle:off": () => showNavigateToggle(document.body, () => {}),
};

(window as unknown as Record<string, unknown>).__a11y = {
  names: Object.keys(SCENARIOS).filter((n) => !n.startsWith("control:")),
  calls,
  show(name: string): boolean {
    current?.destroy();
    current = null;
    document.getElementById("mount")?.replaceChildren();
    for (const h of [...document.body.children]) if (!h.hasAttribute("data-fixture")) h.remove();
    calls.jump = calls.close = calls.more = 0;
    calls.actions.length = 0;
    const make = SCENARIOS[name];
    if (make === undefined) return false;
    current = make();
    return true;
  },
};
