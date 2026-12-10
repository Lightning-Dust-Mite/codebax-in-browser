// @vitest-environment happy-dom
// CIB-31 axe-core run over the rendered usages panel, the S1 touch menu and the stale / back / notice chips (happy-dom).
// axe-core is a DEV-ONLY dependency of apps/extension: it is imported only by this test, never by extension source, so it cannot enter
// a built bundle (bundleIsolation.ts / check-built.ts, ADR-0020, scan for it).
//
// happy-dom has no layout engine, so the rules that need real geometry or painted pixels cannot give a meaningful verdict here. They
// are listed in AXE_NOT_APPLICABLE below, each with its reason, and are NOT_RUN by this file (a real-browser axe run stays NOT_RUN).
// Every other axe rule runs, including all ARIA, name, role, landmark and tabindex rules.
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { showBackChip } from "./backChip";
import { showNotice } from "./notice";
import { mountPanel, type PanelOptions } from "./panelHost";
import { createStaleChip } from "./staleChip";
import type { UsageRow, UsagesResult } from "./usagesView";

/** Rules disabled for this environment only, with the reason. Nothing else is disabled. */
export const AXE_NOT_APPLICABLE: Readonly<Record<string, string>> = {
  "color-contrast": "needs computed colours and painted layout; happy-dom has neither a layout engine nor a canvas",
  "color-contrast-enhanced": "same as color-contrast (AAA variant)",
  "target-size": "needs element geometry (getBoundingClientRect is all zeros in happy-dom)",
  "scrollable-region-focusable": "needs scroll geometry (scrollHeight/clientHeight) that happy-dom does not compute",
};

const rows = (n: number): UsageRow[] =>
  Array.from({ length: n }, (_, i) => ({ path: "a.py", line: i + 1, start: 0, end: 2 }));
const usages = (n: number, total = n): UsagesResult => ({
  status: "usages",
  key: "k",
  state: "usages",
  total,
  page: 0,
  rows: rows(n),
});

const rulesOff = Object.fromEntries(Object.keys(AXE_NOT_APPLICABLE).map((id) => [id, { enabled: false }]));

async function audit(target: Element) {
  const res = await axe.run(target, { rules: rulesOff, resultTypes: ["violations", "incomplete"] });
  return {
    violations: res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`),
    incomplete: res.incomplete.map((v) => v.id),
  };
}

function setup(extra: Partial<PanelOptions> = {}) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const panel = mountPanel(parent, {
    shadow: "open",
    onJump: () => {},
    onClose: () => {},
    onMore: () => {},
    onAction: () => {},
    ...extra,
  });
  const host = parent.firstElementChild as HTMLElement;
  return { parent, panel, host, root: host.shadowRoot as ShadowRoot };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("axe-core over the rendered surfaces (happy-dom)", () => {
  it("runs real rules: the engine is live and reports a known violation", async () => {
    const bad = document.createElement("div");
    bad.innerHTML = `<button></button>`;
    document.body.append(bad);
    const r = await audit(bad);
    expect(r.violations.join("\n")).toContain("button-name");
  });

  it("disables only the documented rules, and the core ARIA/name/role rules really run on the panel", async () => {
    const known = new Set(axe.getRules().map((r) => r.ruleId));
    for (const id of Object.keys(AXE_NOT_APPLICABLE)) expect(known.has(id), id).toBe(true);
    const { panel, host } = setup();
    panel.render(usages(2, 25));
    const res = await axe.run(host, { rules: rulesOff });
    const ran = new Set(res.passes.concat(res.violations, res.incomplete).map((x) => x.id));
    for (const id of [
      "button-name",
      "aria-valid-attr",
      "aria-valid-attr-value",
      "aria-allowed-attr",
      "aria-allowed-role",
      "tabindex",
    ]) {
      expect(ran.has(id), id).toBe(true);
    }
    for (const id of Object.keys(AXE_NOT_APPLICABLE)) expect(ran.has(id), id).toBe(false);
  });

  it.each([
    ["loading", { status: "loading" } as UsagesResult],
    ["usages with Show more", usages(3, 25)],
    ["none", { status: "usages", key: "k", state: "none", total: 0, page: 0, rows: [] } as UsagesResult],
    ["unknown", { status: "usages", key: "k", state: "unknown", total: 0, page: 0, rows: [] } as UsagesResult],
  ])("usages panel (%s) has no axe violations", async (_n, result) => {
    const { panel, host } = setup();
    panel.render(result);
    expect((await audit(host)).violations).toEqual([]);
  });

  it("S1 touch menu (actions and pending) has no axe violations", async () => {
    const acts = [
      { id: "def", label: "Go to definition" },
      { id: "use", label: "Find usages" },
    ];
    const a = setup();
    a.panel.renderMenu("foo", acts);
    expect((await audit(a.host)).violations).toEqual([]);
    const b = setup();
    b.panel.renderMenu("foo", []);
    expect((await audit(b.host)).violations).toEqual([]);
  });

  it("stale chip, back chip and notice have no axe violations", async () => {
    const stale = createStaleChip({ parent: document.body, onRefresh: () => {} });
    expect((await audit(stale.host)).violations).toEqual([]);
    stale.destroy();
    const back = showBackChip(document.body, "Jumped", () => {});
    expect((await audit(back.host)).violations).toEqual([]);
    back.destroy();
    const n = showNotice(document.body, {
      kind: "unindexed",
      text: "Not indexed",
      offer: { label: "Index this repo", run: () => {} },
    } as never);
    expect((await audit(document.body.lastElementChild as Element)).violations).toEqual([]);
    n.destroy();
  });

  it("mutation check: removing an accessible name makes axe report a violation", async () => {
    const { panel, host, root } = setup();
    panel.render(usages(2));
    expect((await audit(host)).violations).toEqual([]);
    root.querySelector("[role=region]")?.removeAttribute("aria-label");
    root.querySelector("[role=group]")?.removeAttribute("aria-label");
    root.querySelector("button[data-row]")?.setAttribute("aria-label", "");
    for (const b of root.querySelectorAll("button")) {
      b.textContent = "";
      b.removeAttribute("aria-label");
    }
    const r = await audit(host);
    expect(r.violations.join("\n")).toMatch(/button-name|aria-/);
  });
});
