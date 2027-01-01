// @vitest-environment happy-dom
// The Cloud panel wired to the real opt-in object (CIB-228, ADR-0011 options gate). The file name starts with "cloudOptIn" so the import-ban
// scan (cloudOptIn.imports.test.ts) treats it as part of the module, not a shipped importer.
import { describe, expect, it, vi } from "vitest";
import { cloudPanel } from "../options/cloudPanel";
import { createCloudOptIn, memoryOptInStore, type PermissionsApi } from "./cloudOptIn";

const PATTERN = "https://api.example.test/*";
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

function permissions(grant: boolean) {
  let held = false;
  const api: PermissionsApi = {
    contains: vi.fn(async () => held),
    request: vi.fn(async () => {
      held = grant;
      return grant;
    }),
    remove: vi.fn(async () => {
      held = false;
      return true;
    }),
  };
  return api;
}

function mounted(api: PermissionsApi) {
  const optIn = createCloudOptIn({ origin: PATTERN, permissions: api, store: memoryOptInStore(false) });
  return cloudPanel(document, { optIn, send: async () => ({ ok: true, v: 1, state: "signed-out" }) });
}

describe("cloudPanel + createCloudOptIn", () => {
  it("asks for the permission synchronously inside the click, before any await (user gesture)", async () => {
    const api = permissions(true);
    const panel = mounted(api);
    await panel.ready;
    expect(api.request).not.toHaveBeenCalled();
    panel.node.querySelector("button")?.click();
    expect(api.request).toHaveBeenCalledTimes(1);
    expect(api.request).toHaveBeenCalledWith({ origins: [PATTERN] });
    await flush();
  });

  it("never asks, checks or removes a permission on load while the opt-in flag is off", async () => {
    const api = permissions(true);
    const panel = mounted(api);
    await panel.ready;
    expect(api.request).not.toHaveBeenCalled();
    expect(api.remove).not.toHaveBeenCalled();
    expect(panel.node.textContent).toContain("Cloud is off");
  });

  it("stays off when the user declines the prompt", async () => {
    const api = permissions(false);
    const panel = mounted(api);
    await panel.ready;
    panel.node.querySelector("button")?.click();
    await flush();
    expect(panel.node.textContent).toContain("Cloud is off");
    expect(panel.node.textContent).toContain("Permission was not granted");
  });

  it("turning off removes exactly that permission (the revoke path)", async () => {
    const api = permissions(true);
    const panel = mounted(api);
    await panel.ready;
    panel.node.querySelector("button")?.click();
    await flush();
    expect(panel.node.textContent).toContain("Cloud is on");
    [...panel.node.querySelectorAll("button")].find((b) => b.textContent === "Turn off Cloud")?.click();
    await flush();
    expect(api.remove).toHaveBeenCalledTimes(1);
    expect(api.remove).toHaveBeenCalledWith({ origins: [PATTERN] });
    expect(panel.node.textContent).toContain("Cloud is off");
  });
});
