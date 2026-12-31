// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { CloudOptIn } from "../cloud/cloudOptIn";
import { CLOUD_OFF_TEXT, CLOUD_ON_TEXT, cloudPanel } from "./cloudPanel";

function optIn(initial: boolean, enableResult: Awaited<ReturnType<CloudOptIn["enable"]>> = { ok: true }) {
  let on = initial;
  const api: CloudOptIn = {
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

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("cloudPanel", () => {
  it("says Cloud is off and offers one button when the user has not opted in", async () => {
    const panel = cloudPanel(document, { optIn: optIn(false), signOut: async () => {} });
    await panel.ready;
    expect(panel.node.textContent).toContain(CLOUD_OFF_TEXT);
    const buttons = panel.node.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe("Turn on Cloud");
  });

  it("asks for the permission on click and then shows Cloud on", async () => {
    const api = optIn(false);
    const panel = cloudPanel(document, { optIn: api, signOut: async () => {} });
    await panel.ready;
    panel.node.querySelector("button")?.click();
    await flush();
    expect(api.enable).toHaveBeenCalledTimes(1);
    expect(panel.node.textContent).toContain(CLOUD_ON_TEXT);
    expect(panel.node.querySelector("button")?.textContent).toBe("Turn off Cloud");
  });

  it("stays off and says so when the permission is denied", async () => {
    const panel = cloudPanel(document, {
      optIn: optIn(false, { ok: false, reason: "denied" }),
      signOut: async () => {},
    });
    await panel.ready;
    panel.node.querySelector("button")?.click();
    await flush();
    expect(panel.node.textContent).toContain(CLOUD_OFF_TEXT);
    expect(panel.node.textContent).toContain("Permission was not granted");
  });

  it("turning off drops the sign-in through the injected signOut", async () => {
    const signOut = vi.fn(async () => {});
    const api = optIn(true);
    const panel = cloudPanel(document, { optIn: api, signOut });
    await panel.ready;
    panel.node.querySelector("button")?.click();
    await flush();
    expect(api.disable).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(panel.node.textContent).toContain(CLOUD_OFF_TEXT);
  });

  it("leaves the button enabled after every transition so Cloud can be turned off again", async () => {
    const panel = cloudPanel(document, { optIn: optIn(false), signOut: async () => {} });
    await panel.ready;
    panel.node.querySelector("button")?.click();
    await flush();
    expect(panel.node.querySelector("button")?.disabled).toBe(false);
    panel.node.querySelector("button")?.click();
    await flush();
    expect(panel.node.textContent).toContain(CLOUD_OFF_TEXT);
    expect(panel.node.querySelector("button")?.disabled).toBe(false);
  });

  it("renders only through textContent", async () => {
    const panel = cloudPanel(document, { optIn: optIn(false), signOut: async () => {} });
    await panel.ready;
    expect(panel.node.innerHTML).not.toMatch(/<(script|img|iframe|a)\b/i);
  });
});
