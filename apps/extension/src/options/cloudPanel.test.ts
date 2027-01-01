// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { CLOUD_OFF_TEXT, CLOUD_ON_TEXT, type CloudOptInPort, cloudPanel } from "./cloudPanel";

function optIn(initial: boolean, enableResult: Awaited<ReturnType<CloudOptInPort["enable"]>> = { ok: true }) {
  let on = initial;
  const api: CloudOptInPort = {
    isEnabled: async () => on,
    enable: vi.fn(async () => {
      if (enableResult.ok) on = true;
      return enableResult;
    }),
    disable: vi.fn(async (onSignedOut: () => Promise<void>) => {
      on = false;
      await onSignedOut();
    }),
  };
  return api;
}

const quiet = async (): Promise<unknown> => ({ ok: true, v: 1, state: "signed-out" });

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

const buttonNamed = (node: HTMLElement, label: string): HTMLButtonElement => {
  const found = [...node.querySelectorAll("button")].find((b) => b.textContent === label);
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
};

describe("cloudPanel", () => {
  it("says Cloud is off and offers one button when the user has not opted in", async () => {
    const panel = cloudPanel(document, { optIn: optIn(false), send: quiet });
    await panel.ready;
    expect(panel.node.textContent).toContain(CLOUD_OFF_TEXT);
    const buttons = panel.node.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe("Turn on Cloud");
  });

  it("asks for the permission on click and then shows Cloud on", async () => {
    const api = optIn(false);
    const panel = cloudPanel(document, { optIn: api, send: quiet });
    await panel.ready;
    panel.node.querySelector("button")?.click();
    await flush();
    expect(api.enable).toHaveBeenCalledTimes(1);
    expect(panel.node.textContent).toContain(CLOUD_ON_TEXT);
    expect(buttonNamed(panel.node, "Turn off Cloud").textContent).toBe("Turn off Cloud");
  });

  it("stays off and says so when the permission is denied", async () => {
    const panel = cloudPanel(document, {
      optIn: optIn(false, { ok: false, reason: "denied" }),
      send: quiet,
    });
    await panel.ready;
    panel.node.querySelector("button")?.click();
    await flush();
    expect(panel.node.textContent).toContain(CLOUD_OFF_TEXT);
    expect(panel.node.textContent).toContain("Permission was not granted");
  });

  it("turning off signs out through send, then removes the permission", async () => {
    const send = vi.fn(quiet);
    const api = optIn(true);
    const panel = cloudPanel(document, { optIn: api, send });
    await panel.ready;
    send.mockClear();
    buttonNamed(panel.node, "Turn off Cloud").click();
    await flush();
    expect(api.disable).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ kind: "cloudSignOut", v: 1 });
    expect(panel.node.textContent).toContain(CLOUD_OFF_TEXT);
  });

  it("leaves the button enabled after every transition so Cloud can be turned off again", async () => {
    const panel = cloudPanel(document, { optIn: optIn(false), send: quiet });
    await panel.ready;
    buttonNamed(panel.node, "Turn on Cloud").click();
    await flush();
    expect(buttonNamed(panel.node, "Turn off Cloud").disabled).toBe(false);
    buttonNamed(panel.node, "Turn off Cloud").click();
    await flush();
    expect(panel.node.textContent).toContain(CLOUD_OFF_TEXT);
    expect(buttonNamed(panel.node, "Turn on Cloud").disabled).toBe(false);
  });

  it("stays off, shows a failure note and keeps the button usable when enable throws", async () => {
    const api = optIn(false);
    api.enable = vi.fn(async () => {
      throw new Error("boom");
    });
    const panel = cloudPanel(document, { optIn: api, send: quiet });
    await panel.ready;
    panel.node.querySelector("button")?.click();
    await flush();
    expect(api.enable).toHaveBeenCalledTimes(1);
    expect(panel.node.textContent).toContain(CLOUD_OFF_TEXT);
    expect(panel.node.textContent).toContain("Cloud could not be changed");
    expect(panel.node.textContent).not.toContain("boom");
    expect(panel.node.querySelector("button")?.disabled).toBe(false);
  });

  it("turns Cloud off and retries the sign-out once after the permission is gone when the first one fails", async () => {
    const send = vi.fn(async (m: unknown) => {
      if ((m as { kind: string }).kind !== "cloudSignOut") return quiet();
      throw new Error("boom");
    });
    const panel = cloudPanel(document, { optIn: optIn(true), send });
    await panel.ready;
    send.mockClear();
    buttonNamed(panel.node, "Turn off Cloud").click();
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(panel.node.textContent).toContain(CLOUD_OFF_TEXT);
    expect(panel.node.textContent).not.toContain("boom");
    expect(buttonNamed(panel.node, "Turn on Cloud").disabled).toBe(false);
  });

  it("re-reads the real state, not a guess, when turning off throws before anything changed", async () => {
    const api = optIn(true);
    api.disable = vi.fn(async () => {
      throw new Error("boom");
    });
    const panel = cloudPanel(document, { optIn: api, send: quiet });
    await panel.ready;
    buttonNamed(panel.node, "Turn off Cloud").click();
    await flush();
    expect(api.disable).toHaveBeenCalledTimes(1);
    expect(panel.node.textContent).toContain(CLOUD_ON_TEXT);
    expect(panel.node.textContent).toContain("Cloud could not be changed");
    expect(buttonNamed(panel.node, "Turn off Cloud").disabled).toBe(false);
  });

  it("ignores a second click while a change is in flight", async () => {
    let release: (r: { ok: true }) => void = () => {};
    const api = optIn(false);
    api.enable = vi.fn(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          release = resolve;
        }),
    );
    const panel = cloudPanel(document, { optIn: api, send: quiet });
    await panel.ready;
    const button = panel.node.querySelector("button");
    button?.click();
    button?.click();
    expect(api.enable).toHaveBeenCalledTimes(1);
    release({ ok: true });
    await flush();
    expect(api.enable).toHaveBeenCalledTimes(1);
    expect(panel.node.querySelector("button")?.disabled).toBe(false);
  });

  it("renders only through textContent", async () => {
    const panel = cloudPanel(document, { optIn: optIn(false), send: quiet });
    await panel.ready;
    expect(panel.node.innerHTML).not.toMatch(/<(script|img|iframe|a)\b/i);
  });
});
