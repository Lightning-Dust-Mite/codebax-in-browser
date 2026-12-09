// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { mountPanel } from "./panelHost";
import type { UsageRow, UsagesResult } from "./usagesView";

// CIB-32 XSS fixtures: every repository-derived string the usages panel can show (a file path in a row, a group heading, a group's
// accessible name, the declaration line, the live-region announcement) is hostile markup here. It must appear as text and create no
// element, no attribute and no handler. `panelHost.test.ts` already covers the row button; this covers the other places a path lands.

const PAYLOADS = [
  '<img src=x onerror="globalThis.pwned=1">',
  "<script>globalThis.pwned=1</script>",
  '"><svg onload=globalThis.pwned=1>',
  "' autofocus onfocus='globalThis.pwned=1",
  "javascript:globalThis.pwned=1",
  "</div></div><iframe srcdoc='x'></iframe>",
  "&lt;b&gt;&#x3c;b&#x3e;",
  "src/‮a.ts",
];

const ALLOWED_TAGS = new Set(["STYLE", "DIV", "BUTTON"]);

afterEach(() => {
  document.body.replaceChildren();
  (globalThis as { pwned?: unknown }).pwned = undefined;
});

function render(path: string, declaration?: string) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const clicks: UsageRow[] = [];
  const panel = mountPanel(parent, {
    shadow: "open",
    ariaLabel: path,
    context: declaration === undefined ? {} : { declaration: { path: declaration, line: 4 } },
    onJump: (r) => clicks.push(r),
    onClose: () => undefined,
    onMore: () => undefined,
  });
  const result: UsagesResult = {
    status: "usages",
    key: "k",
    state: "usages",
    total: 1,
    page: 0,
    rows: [{ path, line: 3, start: 0, end: 2 }],
  };
  panel.render(result);
  const root = (parent.firstElementChild as HTMLElement).shadowRoot as ShadowRoot;
  return { root, panel, clicks };
}

describe.each(PAYLOADS)("hostile repository text %j", (payload) => {
  it("creates only the panel's own elements, with no handler or URL attribute, everywhere a path is shown", () => {
    const { root } = render(payload, payload);
    for (const el of root.querySelectorAll("*")) {
      expect(ALLOWED_TAGS.has(el.tagName)).toBe(true);
      for (const attr of el.getAttributeNames())
        expect(attr).not.toMatch(/^(on|href$|src$|srcdoc$|style$|formaction$)/i);
    }
    expect(root.querySelectorAll("img, script, svg, iframe, a, form, object, embed, link")).toHaveLength(0);
    expect((globalThis as { pwned?: unknown }).pwned).toBeUndefined();
  });

  it("shows the text as text in the heading, the row, the declaration and the group's accessible name", () => {
    const { root } = render(payload, payload);
    const text = root.querySelector("[role=region]")?.textContent ?? "";
    // The path is shown through the display-unit escaper (backslash and hidden characters become escapes), so compare against what
    // the panel itself shows rather than the raw bytes: the markup characters must survive verbatim as text.
    if (/[<>"'&]/.test(payload)) expect(text).toContain(payload.slice(0, 12));
    expect(root.querySelector("[role=group]")?.getAttribute("aria-label")).not.toBeNull();
    expect(root.querySelectorAll("[role=group] > div.h")).toHaveLength(1);
    expect(root.querySelectorAll("button")).toHaveLength(1);
    expect(root.querySelectorAll(".decl")).toHaveLength(1);
  });

  it("a trusted click hands over exactly the row's data (payload verbatim, no evaluation); a script click hands over nothing", () => {
    const { root, clicks } = render(payload);
    const b = root.querySelector("button") as HTMLButtonElement;
    const before = root.innerHTML;
    b.click(); // a script's click: isTrusted false
    expect(clicks).toEqual([]);
    const e = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
    Object.defineProperty(e, "isTrusted", { value: true });
    b.dispatchEvent(e);
    expect(clicks).toEqual([{ path: payload, line: 3, start: 0, end: 2 }]);
    expect(root.innerHTML).toBe(before); // the jump callback is the only effect: the panel is not rewritten from the path
    expect((globalThis as { pwned?: unknown }).pwned).toBeUndefined();
  });
});
