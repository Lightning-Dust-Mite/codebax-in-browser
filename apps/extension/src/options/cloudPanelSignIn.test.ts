// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { type CloudOptInPort, cloudPanel } from "./cloudPanel";

const ok = (state: string, extra: Record<string, unknown> = {}) => ({ ok: true, v: 1, state, ...extra });
const PENDING = ok("pending", {
  userCode: "ABCD-2345",
  verifyUrl: "https://api.example.test/auth/device",
  expiresAtSec: 1_800_000_300,
});

const optIn = (on: boolean): CloudOptInPort => ({
  isEnabled: async () => on,
  enable: async () => ({ ok: true }),
  disable: async () => {},
});

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const named = (node: HTMLElement, label: string): HTMLButtonElement => {
  const found = [...node.querySelectorAll("button")].find((b) => b.textContent === label);
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
};
const labels = (node: HTMLElement): (string | null)[] => [...node.querySelectorAll("button")].map((b) => b.textContent);

/** A panel whose worker answers each request kind from `replies`; the first call is the status read on load. */
async function mount(replies: Record<string, unknown>) {
  const send = vi.fn(async (m: unknown) => replies[(m as { kind: string }).kind]);
  const panel = cloudPanel(document, { optIn: optIn(true), send });
  await panel.ready;
  return { panel, send };
}
const kinds = (send: { mock: { calls: unknown[][] } }) => send.mock.calls.map((c) => (c[0] as { kind: string }).kind);

describe("cloudPanel sign-in", () => {
  it("reads the status once on load and offers Sign in when signed out", async () => {
    const { panel, send } = await mount({ cloudCheck: ok("signed-out") });
    expect(kinds(send)).toEqual(["cloudCheck"]);
    expect(labels(panel.node)).toEqual(["Sign in", "Turn off Cloud"]);
  });

  it("sends exactly one cloudSignIn per Sign in click and shows the pending code, address and expiry as text", async () => {
    const { panel, send } = await mount({ cloudCheck: ok("signed-out"), cloudSignIn: PENDING });
    send.mockClear();
    named(panel.node, "Sign in").click();
    await flush();
    expect(send.mock.calls).toEqual([[{ kind: "cloudSignIn", v: 1 }]]);
    const text = panel.node.textContent ?? "";
    expect(text).toContain("ABCD-2345");
    expect(text).toContain("https://api.example.test/auth/device");
    expect(text).toContain("Expires");
    expect(panel.node.querySelector("a")).toBeNull();
    expect(labels(panel.node)).toEqual(["Check sign-in", "Cancel", "Turn off Cloud"]);
  });

  it("sends exactly one cloudCheck per Check sign-in click and shows Signed in when approved", async () => {
    const { panel, send } = await mount({ cloudCheck: PENDING });
    send.mockClear();
    send.mockImplementation(async () => ok("signed-in"));
    named(panel.node, "Check sign-in").click();
    await flush();
    expect(send.mock.calls).toEqual([[{ kind: "cloudCheck", v: 1 }]]);
    expect(panel.node.textContent).toContain("Signed in.");
    expect(labels(panel.node)).toEqual(["Refresh", "Sign out", "Turn off Cloud"]);
  });

  it("sends exactly one cloudSignOut for Cancel and goes back to Sign in", async () => {
    const { panel, send } = await mount({ cloudCheck: PENDING });
    send.mockClear();
    send.mockImplementation(async () => ok("signed-out"));
    named(panel.node, "Cancel").click();
    await flush();
    expect(send.mock.calls).toEqual([[{ kind: "cloudSignOut", v: 1 }]]);
    expect(labels(panel.node)).toEqual(["Sign in", "Turn off Cloud"]);
  });

  it("ignores a second click while a request is in flight", async () => {
    let release: (r: unknown) => void = () => {};
    const { panel, send } = await mount({ cloudCheck: ok("signed-out") });
    send.mockClear();
    send.mockImplementation(() => new Promise((r) => (release = r)));
    const button = named(panel.node, "Sign in");
    button.click();
    button.click();
    expect(send).toHaveBeenCalledTimes(1);
    release(PENDING);
    await flush();
    expect(labels(panel.node)).toContain("Check sign-in");
  });

  it("renders the approval address literally when it contains markup", async () => {
    const url = "https://api.example.test/auth/<b>x</b>";
    const { panel } = await mount({ cloudCheck: ok("pending", { ...PENDING, verifyUrl: url }) });
    expect(panel.node.textContent).toContain(url);
    expect(panel.node.querySelector("b")).toBeNull();
  });

  it("refuses a user code containing markup, so it is never rendered", async () => {
    const { panel } = await mount({ cloudCheck: ok("pending", { ...PENDING, userCode: "<b>CODE</b>" }) });
    expect(panel.node.querySelector("b")).toBeNull();
    expect(panel.node.textContent).not.toContain("CODE");
    expect(panel.node.textContent).toContain("Sign-in could not be completed.");
  });

  it("never shows a token or a device code: a reply carrying one is refused whole", async () => {
    const leak = ok("pending", {
      ...PENDING,
      sessionToken: `cbxs_${"A".repeat(43)}`,
      deviceCode: "device-code-example-1",
    });
    const { panel } = await mount({ cloudCheck: leak });
    expect(panel.node.textContent).not.toContain("cbxs_");
    expect(panel.node.textContent).not.toContain("device-code-example-1");
    expect(panel.node.textContent).not.toContain("ABCD-2345");
  });

  it("says so when the worker does not answer, and keeps Sign in usable", async () => {
    const { panel } = await mount({});
    expect(panel.node.textContent).toContain("Sign-in could not be completed.");
    expect(named(panel.node, "Sign in").disabled).toBe(false);
  });

  it("shows the outcome words for a declined, expired or delayed sign-in", async () => {
    for (const [state, words] of [
      ["denied", "declined"],
      ["expired", "expired"],
      ["try-later", "try again"],
    ] as const) {
      const { panel } = await mount({ cloudCheck: ok(state) });
      expect(panel.node.textContent).toContain(words);
      expect(labels(panel.node)).toEqual(["Sign in", "Turn off Cloud"]);
    }
  });

  it("falls back to the Cloud-off view when the worker says Cloud is off", async () => {
    const { panel } = await mount({ cloudCheck: ok("off") });
    expect(labels(panel.node)).toEqual(["Turn on Cloud"]);
  });

  it("makes no request while Cloud is off", async () => {
    const send = vi.fn(async () => ok("signed-out"));
    const panel = cloudPanel(document, { optIn: optIn(false), send });
    await panel.ready;
    expect(send).not.toHaveBeenCalled();
  });
});
