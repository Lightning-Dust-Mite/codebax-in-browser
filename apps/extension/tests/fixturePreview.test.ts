// @vitest-environment happy-dom
// CIB-21 P6: the prebuilt fixtures of tools/fixture-preview produce the state each one is labelled with, and the preview shell carries
// the banner. The fixtures are assigned to the REAL lazy types below, so a drift in those types fails typecheck here.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BANNER,
  INDEX_FIXTURES,
  RUN_SCRIPT,
  USAGES_FIXTURES,
  usagesPage,
} from "../../../tools/fixture-preview/fixtures";
import { FIXTURE_LABEL, type IndexViewState, mountIndexProgress } from "../src/lazy/indexProgressView";
import { mountPanel } from "../src/lazy/panelHost";
import { type UsagesResult, viewOf } from "../src/lazy/usagesView";

const noop = () => {};
const template = readFileSync(resolve(import.meta.dirname, "../../../tools/fixture-preview/template.html"), "utf8");

describe("fixture preview shell", () => {
  it("carries the banner in the static page", () => {
    expect(template).toContain(BANNER);
    expect(BANNER).toBe("FIXTURE PREVIEW — mock data, not a working extension, not real-browser verification");
  });
});

describe("usages fixtures", () => {
  it.each(USAGES_FIXTURES.map((f) => [f.id, f] as const))("%s renders its labelled state", (_id, f) => {
    const parent = document.createElement("div");
    const panel = mountPanel(parent, { shadow: "open", onJump: noop, onClose: noop, onMore: noop });
    panel.render(f.result as UsagesResult);
    const region = parent.firstElementChild?.shadowRoot?.querySelector("[role=region]");
    expect(region?.getAttribute("data-state")).toBe(f.expect);
    panel.destroy();
  });

  it("only the none fixture says nothing was found", () => {
    const saying = USAGES_FIXTURES.filter((f) =>
      viewOf(f.result as UsagesResult).banner.includes("No usages found in this snapshot"),
    );
    expect(saying.map((f) => f.id)).toEqual(["none"]);
  });

  it("pages of the listing continue each other and cover all 45 rows", () => {
    const parent = document.createElement("div");
    const panel = mountPanel(parent, { shadow: "open", onJump: noop, onClose: noop, onMore: noop });
    for (const page of [0, 1, 2]) panel.render(usagesPage(page) as UsagesResult);
    const rows = parent.firstElementChild?.shadowRoot?.querySelectorAll("button[data-row]");
    expect(rows?.length).toBe(45);
    panel.destroy();
  });
});

describe("indexing fixtures", () => {
  it.each(INDEX_FIXTURES.map((f) => [f.id, f] as const))("%s shows its text and the fixture label", (_id, f) => {
    const parent = document.createElement("div");
    const view = mountIndexProgress(parent, { fixture: true, onStart: noop, onCancel: noop, onDismiss: noop });
    view.render(f.state as IndexViewState);
    const root = parent.firstElementChild?.shadowRoot;
    expect(root?.textContent).toContain(f.text);
    const label = [...(root?.querySelectorAll("p") ?? [])].find((p) => p.textContent === FIXTURE_LABEL);
    expect(label?.hidden).toBe(false);
    view.destroy();
  });

  it("every scripted step is valid for the view (percent shown, never invented)", () => {
    const parent = document.createElement("div");
    const view = mountIndexProgress(parent, { fixture: true, onStart: noop, onCancel: noop, onDismiss: noop });
    for (const s of RUN_SCRIPT.filter((x) => x.status === "running" && x.total !== undefined)) {
      view.render(s as IndexViewState);
      expect(parent.firstElementChild?.shadowRoot?.textContent).toContain(`(${s.percent}%)`);
    }
    view.destroy();
  });
});
