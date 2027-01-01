// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { CLOUD_LOOKUP_TEXT, type CloudOptInPort, cloudPanel } from "./cloudPanel";

const TOKEN = `cbxs_${"A".repeat(43)}`;
const EXPIRES = 1_800_086_400;
const session = (workspaces: { id: string; kind: string }[] = [{ id: "ws_1", kind: "personal" }]) => ({
  ok: true,
  v: 1,
  state: "session",
  expiresAtSec: EXPIRES,
  workspaces,
});
const state = (s: string) => ({ ok: true, v: 1, state: s });

const optIn = (on: boolean): CloudOptInPort => ({
  isEnabled: async () => on,
  enable: async () => ({ ok: true }),
  disable: async () => {},
});
const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const named = (node: HTMLElement, label: string): HTMLButtonElement => {
  const found = [...node.querySelectorAll("button")].find((b) => b.textContent === label);
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
};
const labels = (node: HTMLElement): (string | null)[] => [...node.querySelectorAll("button")].map((b) => b.textContent);
const kinds = (send: { mock: { calls: unknown[][] } }) => send.mock.calls.map((c) => (c[0] as { kind: string }).kind);

/** `replies[kind]` is a value or a list consumed one per call (the last one repeats). */
async function mount(replies: Record<string, unknown | unknown[]>, on = true) {
  const counts: Record<string, number> = {};
  const send = vi.fn(async (m: unknown) => {
    const kind = (m as { kind: string }).kind;
    const r = replies[kind];
    const i = counts[kind] ?? 0;
    counts[kind] = i + 1;
    const v = Array.isArray(r) ? (r[Math.min(i, r.length - 1)] as unknown) : r;
    if (v instanceof Error) throw v;
    return v;
  });
  const panel = cloudPanel(document, { optIn: optIn(on), send });
  await panel.ready;
  await flush();
  return { panel, send };
}

describe("cloudPanel session view", () => {
  it("opens signed in: one check, one session read, then expiry, workspaces, Refresh and Sign out", async () => {
    const { panel, send } = await mount({ cloudCheck: state("signed-in"), cloudSession: session() });
    expect(kinds(send)).toEqual(["cloudCheck", "cloudSession"]);
    const text = panel.node.textContent ?? "";
    expect(text).toContain("Signed in.");
    expect(text).toContain(new Date(EXPIRES * 1000).toLocaleString());
    expect(text).toContain("personal");
    expect(text).toContain("ws_1");
    expect(labels(panel.node)).toEqual(["Refresh", "Sign out", "Turn off Cloud"]);
  });

  it("Refresh sends exactly one cloudSession and shows the new workspaces", async () => {
    const { panel, send } = await mount({
      cloudCheck: state("signed-in"),
      cloudSession: [session(), session([{ id: "ws_2", kind: "team" }])],
    });
    send.mockClear();
    named(panel.node, "Refresh").click();
    await flush();
    expect(send.mock.calls).toEqual([[{ kind: "cloudSession", v: 1 }]]);
    expect(panel.node.textContent).toContain("ws_2");
    expect(panel.node.textContent).not.toContain("ws_1");
  });

  it("shows a capped list: five workspaces and a count of the rest", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `ws_${i}`, kind: "team" }));
    const { panel } = await mount({ cloudCheck: state("signed-in"), cloudSession: session(many) });
    const text = panel.node.textContent ?? "";
    expect(text).toContain("ws_4");
    expect(text).not.toContain("ws_5");
    expect(text).toContain("7 more");
  });

  it("on a 401 shows signed out with 'Session ended' and makes no further request until Sign in", async () => {
    const { panel, send } = await mount({
      cloudCheck: state("signed-in"),
      cloudSession: [session(), state("signed-out")],
      cloudSignIn: state("pending"),
    });
    send.mockClear();
    named(panel.node, "Refresh").click();
    await flush();
    expect(kinds(send)).toEqual(["cloudSession"]);
    expect(panel.node.textContent).toContain("Session ended");
    expect(panel.node.textContent).not.toContain("ws_1");
    expect(labels(panel.node)).toEqual(["Sign in", "Turn off Cloud"]);
    await flush();
    expect(kinds(send)).toEqual(["cloudSession"]);
  });

  it.each([
    ["a network failure", new Error("offline")],
    ["an error state", state("error")],
    ["try-later", state("try-later")],
    ["an extra key on the reply", { ...session(), sessionToken: TOKEN }],
    ["a forbidden reply", { ok: false, reason: "forbidden" }],
  ])("after %s on Refresh says 'Could not refresh', stays signed in and keeps the last view", async (_n, reply) => {
    const { panel, send } = await mount({ cloudCheck: state("signed-in"), cloudSession: [session(), reply] });
    send.mockClear();
    named(panel.node, "Refresh").click();
    await flush();
    const text = panel.node.textContent ?? "";
    expect(text).toContain("Could not refresh");
    expect(text).toContain("Signed in.");
    expect(text).toContain("ws_1");
    expect(text).not.toContain("cbxs_");
    expect(labels(panel.node)).toEqual(["Refresh", "Sign out", "Turn off Cloud"]);
    expect(kinds(send)).toEqual(["cloudSession"]);
  });

  it("a failed read on open still shows signed in, with Refresh, and no workspace list", async () => {
    const { panel } = await mount({ cloudCheck: state("signed-in"), cloudSession: new Error("offline") });
    expect(panel.node.textContent).toContain("Could not refresh");
    expect(labels(panel.node)).toEqual(["Refresh", "Sign out", "Turn off Cloud"]);
  });

  it("Sign out sends exactly one cloudSignOut and renders signed out", async () => {
    const { panel, send } = await mount({
      cloudCheck: state("signed-in"),
      cloudSession: session(),
      cloudSignOut: state("signed-out"),
    });
    send.mockClear();
    named(panel.node, "Sign out").click();
    await flush();
    expect(send.mock.calls).toEqual([[{ kind: "cloudSignOut", v: 1 }]]);
    expect(labels(panel.node)).toEqual(["Sign in", "Turn off Cloud"]);
    expect(panel.node.textContent).not.toContain("ws_1");
    expect(panel.node.textContent).not.toContain("Session ended");
  });

  it("never puts a token, device code or proof in the DOM in any state", async () => {
    const replies = {
      cloudCheck: state("signed-in"),
      cloudSession: [
        session(),
        { ...session(), sessionToken: TOKEN, deviceCode: "dc", proof: "p" },
        state("signed-out"),
      ],
    };
    const { panel } = await mount(replies);
    const dom = () => panel.node.innerHTML;
    for (const step of [undefined, "Refresh", "Refresh"]) {
      if (step !== undefined) {
        named(panel.node, step).click();
        await flush();
      }
      expect(dom()).not.toMatch(/cbxs_|deviceCode|device-code|sessionToken|proof|verifier/i);
    }
  });

  it("renders server text as text: no element other than paragraphs and buttons", async () => {
    const { panel } = await mount({ cloudCheck: state("signed-in"), cloudSession: session() });
    const tags = new Set([...panel.node.querySelectorAll("*")].map((e) => e.tagName));
    expect([...tags].sort()).toEqual(["BUTTON", "P"]);
  });
});

describe("cloudPanel with Cloud off", () => {
  it("makes no request, and adds one sentence naming what a lookup would send", async () => {
    const { panel, send } = await mount({}, false);
    expect(send).not.toHaveBeenCalled();
    expect(CLOUD_LOOKUP_TEXT).toMatch(/repository id/);
    expect(CLOUD_LOOKUP_TEXT).toMatch(/commit/);
    expect(CLOUD_LOOKUP_TEXT).toMatch(/file path/);
    expect(panel.node.textContent).toContain(CLOUD_LOOKUP_TEXT);
    expect(panel.node.querySelectorAll("p")).toHaveLength(2);
    expect(labels(panel.node)).toEqual(["Turn on Cloud"]);
  });
});
