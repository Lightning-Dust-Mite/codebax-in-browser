// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureShadowRoots, rootOf } from "../../tests/support/shadowCapture";
import { INCOMPLETE_TEXT, NO_DEFINITION_TEXT, UNAVAILABLE_TEXT } from "./definitionController";
import { NOTICE_DISMISS, showNotice } from "./notice";

// MOCK/UNIT ONLY (happy-dom).

captureShadowRoots();
afterEach(() => document.body.replaceChildren());

const button = (host: Element) => host.shadowRoot?.querySelector("button") as HTMLButtonElement;
function userClick(target: Element): void {
  const e = new MouseEvent("click", { bubbles: true, composed: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  target.dispatchEvent(e);
}
const mount = (text: string) => {
  const handle = showNotice(document.body, { kind: "unavailable", text });
  return { handle, host: document.body.lastElementChild as Element };
};

describe("click-path notice", () => {
  it("shows its text as text in a status region, never as markup", () => {
    const { host } = mount("<img src=x onerror=alert(1)>");
    expect(host.shadowRoot?.querySelector('[role="status"] span')?.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(host.shadowRoot?.querySelectorAll("img, script, a, iframe")).toHaveLength(0);
    expect(button(host).textContent).toBe(NOTICE_DISMISS);
  });

  it("destroy removes it and is idempotent", () => {
    const { handle } = mount(UNAVAILABLE_TEXT);
    expect(document.body.children).toHaveLength(1);
    handle.destroy();
    handle.destroy();
    expect(document.body.children).toHaveLength(0);
  });

  it("only a trusted click on the button dismisses it", () => {
    const { host } = mount(NO_DEFINITION_TEXT);
    button(host).click();
    host.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(document.body.children).toHaveLength(1);
    userClick(button(host));
    expect(document.body.children).toHaveLength(0);
  });

  it("the incomplete notice is a polite status with the text and a Dismiss button only: no offer", () => {
    showNotice(document.body, { kind: "incomplete", text: INCOMPLETE_TEXT });
    const host = document.body.lastElementChild as Element;
    const box = host.shadowRoot?.querySelector('[role="status"]');
    expect(box?.querySelector("span")?.textContent).toBe("Not found in this version's partial index.");
    expect([...(host.shadowRoot?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
      NOTICE_DISMISS,
    ]);
    userClick(button(host));
    expect(document.body.children).toHaveLength(0);
  });

  it("the unindexed offer is a second button: only a trusted click runs it, once, and the notice goes away", () => {
    const run = vi.fn();
    showNotice(document.body, {
      kind: "unindexed",
      text: "This version is not indexed yet.",
      offer: { label: "Index this version", run },
    });
    const host = document.body.lastElementChild as Element;
    const buttons = [...(host.shadowRoot?.querySelectorAll("button") ?? [])];
    expect(buttons.map((b) => b.textContent)).toEqual(["Index this version", NOTICE_DISMISS]);
    expect(run).not.toHaveBeenCalled();
    (buttons[0] as HTMLButtonElement).click(); // a script's click
    expect(run).not.toHaveBeenCalled();
    userClick(buttons[0] as Element);
    expect(run).toHaveBeenCalledTimes(1);
    expect(document.body.children).toHaveLength(0);
  });

  it("a throwing offer still removes the notice and never leaks the error", () => {
    showNotice(document.body, {
      kind: "unindexed",
      text: "x",
      offer: {
        label: "o",
        run: () => {
          throw new Error("boom");
        },
      },
    });
    const host = document.body.lastElementChild as Element;
    expect(() => userClick(host.shadowRoot?.querySelector("button") as Element)).not.toThrow();
    expect(document.body.children).toHaveLength(0);
  });

  it("installs no timer and no observer, and takes no focus", () => {
    const spies = [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
    const before = document.activeElement;
    const { handle } = mount(UNAVAILABLE_TEXT);
    expect(document.activeElement).toBe(before);
    handle.destroy();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("partial-index notice (Tier A hit)", () => {
  const LABEL = "Partial index: definition at src/b.ts, line 7.";
  const labels = (host: Element) => [...(rootOf(host)?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
  const buttons = (host: Element) => [...(rootOf(host)?.querySelectorAll("button") ?? [])] as HTMLButtonElement[];

  it("the shadow root is CLOSED: a page script cannot read or restyle the label or the Open button", () => {
    showNotice(document.body, { kind: "partial", text: LABEL, follow: () => undefined });
    const host = document.body.lastElementChild as Element;
    expect(host.shadowRoot).toBeNull();
    expect(rootOf(host)?.mode).toBe("closed");
    showNotice(document.body, { kind: "incomplete", text: "x" });
    expect((document.body.lastElementChild as Element).shadowRoot).not.toBeNull(); // every other notice is unchanged
  });

  it("with an open action shows the label, Open and Dismiss; a trusted click on Open runs it with THAT event, once, and closes", () => {
    const open = vi.fn();
    showNotice(document.body, { kind: "partial", text: LABEL, follow: open });
    const host = document.body.lastElementChild as Element;
    expect(rootOf(host)?.querySelector('[role="status"] span')?.textContent).toBe(LABEL);
    expect(labels(host)).toEqual(["Open", NOTICE_DISMISS]);
    let seen: Event | undefined;
    const e = new MouseEvent("click", { bubbles: true, composed: true });
    Object.defineProperty(e, "isTrusted", { value: true });
    (buttons(host)[0] as HTMLButtonElement).addEventListener("click", (ev) => {
      seen = ev;
    });
    (buttons(host)[0] as HTMLButtonElement).dispatchEvent(e);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[0]).toBe(e);
    expect(seen).toBe(e);
    expect(document.body.children).toHaveLength(0);
  });

  it("an untrusted click on Open runs nothing", () => {
    const open = vi.fn();
    showNotice(document.body, { kind: "partial", text: LABEL, follow: open });
    const host = document.body.lastElementChild as Element;
    buttons(host)[0]?.click();
    expect(open).not.toHaveBeenCalled();
    expect(document.body.children).toHaveLength(1);
  });

  it("Dismiss closes without running Open", () => {
    const open = vi.fn();
    showNotice(document.body, { kind: "partial", text: LABEL, follow: open });
    const host = document.body.lastElementChild as Element;
    userClick(buttons(host)[1] as Element);
    expect(open).not.toHaveBeenCalled();
    expect(document.body.children).toHaveLength(0);
  });

  it("without an open action (same file) the label has Dismiss only", () => {
    showNotice(document.body, { kind: "partial", text: LABEL });
    expect(labels(document.body.lastElementChild as Element)).toEqual([NOTICE_DISMISS]);
  });

  it("is a result (rank 2): an indexing offer replaces nothing of it and a result replaces it", () => {
    showNotice(document.body, { kind: "partial", text: LABEL });
    showNotice(document.body, { kind: "unindexed", text: "x", offer: { label: "Index", run: () => undefined } });
    expect(document.body.children).toHaveLength(1);
    expect(rootOf(document.body.lastElementChild)?.querySelector("span")?.textContent).toBe(LABEL);
  });
});

describe("cloud notice", () => {
  it("shows Open and Dismiss; a trusted click on Open runs follow once with ITS event and the notice goes away", () => {
    const follow = vi.fn();
    showNotice(document.body, {
      kind: "cloud",
      text: "Cloud answer, not checked on this device: src/b.ts, line 7.",
      follow,
    });
    const host = document.body.lastElementChild as Element;
    const labels = [...(host.shadowRoot?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
    expect(labels).toEqual(["Open", NOTICE_DISMISS]);
    (host.shadowRoot?.querySelector("button") as HTMLButtonElement).click();
    expect(follow).not.toHaveBeenCalled();
    userClick(host.shadowRoot?.querySelector("button") as HTMLButtonElement);
    expect(follow).toHaveBeenCalledTimes(1);
    expect(document.body.children).toHaveLength(0);
  });
});
