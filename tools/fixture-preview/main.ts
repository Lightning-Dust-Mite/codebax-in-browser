// FIXTURE PREVIEW page script (CIB-21 P6). Mounts the real, unwired lazy UI modules against prebuilt fixtures. Nothing here is the
// extension: no chrome.* API, no network, no storage, no page navigation. Callbacks only append to an on-page log.
// "@lazy/..." is an alias that build.mjs maps to apps/extension/src/lazy (a plain relative path would cross the tools/ import boundary).
import { mountIndexProgress } from "@lazy/indexProgressView";
import { mountPanel } from "@lazy/panelHost";
import { createStaleChip } from "@lazy/staleChip";
import {
  BANNER,
  DECLARATION,
  INDEX_FIXTURES,
  type IndexFixtureState,
  RUN_SCRIPT,
  USAGES_FIXTURES,
  usagesPage,
} from "./fixtures";

const appEl = document.getElementById("app");
if (!appEl) throw new Error("missing #app");
const app: HTMLElement = appEl;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

type Card = { body: HTMLElement; log: (msg: string) => void };

/** A screen: it carries its own copy of the banner, so a screenshot of any one card is still labelled. */
function card(title: string, intro: string): Card {
  const section = h("section", undefined, "card");
  section.append(h("div", BANNER, "card-banner"), h("h2", title), h("p", intro, "intro"));
  const body = h("div");
  const logBox = h("pre", "(event log: callbacks the module would hand to a real extension appear here)", "log");
  logBox.setAttribute("aria-label", `${title} event log`);
  let lines: string[] = [];
  section.append(body, logBox);
  app.append(section);
  return {
    body,
    log: (msg) => {
      lines = [...lines, msg].slice(-6);
      logBox.textContent = lines.join("\n");
    },
  };
}

function chips<T extends { id: string; label: string }>(
  parent: HTMLElement,
  items: T[],
  onPick: (item: T) => void,
  name: string,
): void {
  const bar = h("div", undefined, "chips");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", name);
  const buttons = items.map((item) => {
    const b = h("button", item.label);
    b.type = "button";
    b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => {
      for (const o of buttons) o.setAttribute("aria-pressed", String(o === b));
      onPick(item);
    });
    return b;
  });
  bar.append(...buttons);
  parent.append(bar);
  buttons[0]?.click();
}

// --- Find Usages panel (usagesView.ts + panelHost.ts) ---
{
  const c = card(
    "Find Usages panel",
    "Real panel module and view model, mock rows. Click a row or press Enter on it, use arrow keys, Escape and Show more.",
  );
  const trigger = h("button", "Find Usages (focus returns here on Escape)", "trigger");
  trigger.type = "button";
  const mount = h("div", undefined, "mount");
  let panel: ReturnType<typeof mountPanel> | null = null;
  chips(
    c.body,
    USAGES_FIXTURES,
    (f) => {
      panel?.destroy();
      mount.replaceChildren();
      const p = mountPanel(mount, {
        shadow: "open", // a preview page that shows the panel, not the extension: nothing here is the page's to protect
        context: { currentPath: DECLARATION.path, declaration: DECLARATION },
        restoreFocus: trigger,
        onJump: (row) => c.log(`onJump ${row.path}:${row.line} (mock: nothing navigates)`),
        onClose: () => c.log("onClose (a real extension would unmount the panel)"),
        onMore: (page) => {
          c.log(`onMore page ${page} (served from fixture)`);
          p.render(usagesPage(page));
        },
      });
      panel = p;
      p.render(f.result);
      c.log(`shown: ${f.id}. ${f.note}`);
    },
    "Find Usages fixture states",
  );
  c.body.append(trigger, mount);
}

// --- Indexing progress (indexProgressView.ts) ---
{
  const c = card(
    "Indexing progress and cancel",
    "Real progress view, mock states. Pick a state, or use Start to run the scripted flow (Advance steps it; Cancel cancels it).",
  );
  let step = -1;
  let cancelling = false;
  const mount = h("div", undefined, "mount");
  const advance = h("button", "Advance scripted run");
  advance.type = "button";
  const view = mountIndexProgress(mount, {
    fixture: true,
    label: "Indexing progress (fixture)",
    onStart: () => {
      step = 0;
      cancelling = false;
      c.log("onStart (the consent click; mock: nothing is downloaded)");
      view.render(RUN_SCRIPT[0] as IndexFixtureState);
    },
    onDismiss: () => c.log("onDismiss (mock: the view stays so the other states can be shown)"),
    onCancel: () => {
      cancelling = true;
      c.log("onCancel (mock: no request is sent)");
      view.render({ status: "cancelling", fixture: true });
    },
  });
  advance.addEventListener("click", () => {
    if (cancelling) {
      cancelling = false;
      step = -1;
      c.log("advance: cancel confirmed");
      view.render({ status: "cancelled", fixture: true });
      return;
    }
    if (step < 0 || step >= RUN_SCRIPT.length - 1) {
      c.log("advance: no run in progress (click Start indexing first)");
      return;
    }
    step += 1;
    c.log(`advance: step ${step + 1} of ${RUN_SCRIPT.length}`);
    view.render(RUN_SCRIPT[step] as IndexFixtureState);
  });
  chips(
    c.body,
    INDEX_FIXTURES,
    (f) => {
      step = -1;
      cancelling = false;
      view.render(f.state);
      c.log(`shown: ${f.id}`);
    },
    "Indexing fixture states",
  );
  c.body.append(mount, advance);
}

// --- Stale chip (staleChip.ts) ---
{
  const c = card(
    "Stale-page chip",
    "Real chip module. It is position: fixed (bottom right of this window) while shown.",
  );
  let chip: ReturnType<typeof createStaleChip> | null = null;
  const toggle = h("button", "Show stale chip");
  toggle.type = "button";
  toggle.addEventListener("click", () => {
    if (chip) {
      chip.destroy();
      chip = null;
      toggle.textContent = "Show stale chip";
      c.log("chip destroyed");
    } else {
      chip = createStaleChip({
        parent: document.body,
        onRefresh: () => c.log("onRefresh (mock: the page does not reload)"),
      });
      toggle.textContent = "Hide stale chip";
      c.log("chip shown");
    }
  });
  c.body.append(toggle);
}
