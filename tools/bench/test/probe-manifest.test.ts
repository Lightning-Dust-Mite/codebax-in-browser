import fs from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(fs.readFileSync(new URL("../static/manifest.json", import.meta.url), "utf8")) as {
  manifest_version: number;
  background: { service_worker: string; type?: string };
  permissions: string[];
  host_permissions: string[];
};

describe("probe manifest", () => {
  it("declares the service worker as a module (the emitted worker is an ES module)", () => {
    expect(manifest.background.type).toBe("module");
  });
  it("keeps permissions minimal and network access loopback-only", () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions.sort()).toEqual(["alarms", "offscreen", "storage"]);
    expect(manifest.host_permissions).toEqual(["http://127.0.0.1/*"]);
  });
});
