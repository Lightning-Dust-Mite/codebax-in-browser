// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { captureShadowRoots, rootOf } from "../../tests/support/shadowCapture";
import { showBackChip } from "./backChip";
import { showNotice } from "./notice";
import { mountChip } from "./surface";

// CIB-32 XSS fixtures for the message surfaces (the notice, the back chip and any chip text set later): a symbol or path taken from a
// repository is hostile here. Each must appear verbatim as text in the one label, create no element beyond the chip's own, and carry no
// handler or URL attribute. `panelHostXss.test.ts` covers the usages panel; this covers the chips and the click-path notice.

const PAYLOADS: readonly [string, string][] = [
  ["img onerror", '<img src=x onerror="globalThis.pwned=1">'],
  ["script", "<script>globalThis.pwned=1</script>"],
  ["svg onload", '"><svg onload=globalThis.pwned=1>'],
  ["javascript url", "javascript:globalThis.pwned=1"],
  ["entity", "&lt;b&gt;&#x3c;b&#x3e;"],
  ["rtl override", "src/‮a.ts‬⁦x⁩"],
  ["control chars", "a\u0000b\u0007c\u001bd e f\u0085"],
  ["very long", `<b>${"x".repeat(200_000)}</b>`],
  ["very long path-like", `${"dir/".repeat(50_000)}<img src=x onerror=1>.ts`],
];
captureShadowRoots();
const OWN_TAGS = new Set(["STYLE", "DIV", "SPAN", "BUTTON"]);

afterEach(() => {
  document.body.replaceChildren();
  (globalThis as { pwned?: unknown }).pwned = undefined;
});

function inspect(host: Element, expected: string): void {
  const root = rootOf(host) as ShadowRoot;
  expect(root.querySelector("[role=status] > span")?.textContent).toBe(expected);
  for (const el of root.querySelectorAll("*")) {
    expect(OWN_TAGS.has(el.tagName)).toBe(true);
    for (const attr of el.getAttributeNames()) expect(attr).not.toMatch(/^(on|href$|src$|srcdoc$|formaction$|style$)/i);
  }
  expect(root.querySelectorAll("img, script, svg, iframe, a, form, object, embed, link")).toHaveLength(0);
  expect((globalThis as { pwned?: unknown }).pwned).toBeUndefined();
}
const last = (): Element => document.body.lastElementChild as Element;

describe.each(PAYLOADS)("hostile text: %s", (_name, payload) => {
  it("the click-path notice shows it as text only (every notice kind)", () => {
    for (const kind of ["no-definition", "incomplete", "unavailable", "partial"] as const) {
      const handle = showNotice(document.body, { kind, text: payload });
      inspect(last(), payload);
      handle.destroy();
    }
  });

  it("the unindexed offer shows hostile text and a hostile offer label as text only", () => {
    const handle = showNotice(document.body, {
      kind: "unindexed",
      text: payload,
      offer: { label: payload, run: () => undefined },
    });
    inspect(last(), payload);
    const buttons = (rootOf(last()) as ShadowRoot).querySelectorAll("button");
    expect(buttons[0]?.textContent).toBe(payload);
    handle.destroy();
  });

  it("the back chip and a chip's later setText show it as text only", () => {
    const back = showBackChip(document.body, payload, () => undefined);
    inspect(last(), payload);
    back.destroy();
    const chip = mountChip(document.body, "x", []);
    chip.setText(payload);
    inspect(last(), payload);
    chip.destroy();
  });
});
