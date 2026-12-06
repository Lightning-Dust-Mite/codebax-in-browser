import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { makeShooter, manifestEntry, shotFile, sourceFromEnv, VIEWPORTS } from "./shots.mjs";

const PNG = Buffer.from("89504e470d0a1a0a", "hex");

test("shotFile: slot names are <step>-<viewport>.png and bad names are refused", () => {
  assert.equal(shotFile("usages-panel", "mobile"), "usages-panel-mobile.png");
  assert.throws(() => shotFile("Usages Panel", "mobile"));
  assert.throws(() => shotFile("usages-panel", "watch"));
});

test("the three docs viewports are 1280x800, 820x1180 and an emulated-touch 390x844", () => {
  assert.deepEqual([VIEWPORTS.desktop.width, VIEWPORTS.desktop.height], [1280, 800]);
  assert.deepEqual([VIEWPORTS.tablet.width, VIEWPORTS.tablet.height], [820, 1180]);
  assert.deepEqual([VIEWPORTS.mobile.width, VIEWPORTS.mobile.height, VIEWPORTS.mobile.touch], [390, 844, true]);
});

test("manifestEntry: records file, size, step, viewport, source run and the fixture disclaimer", () => {
  const e = manifestEntry({ step: "blob-idle", viewport: "desktop", bytes: PNG, source: { run: "r", commit: "c" } });
  assert.equal(e.file, "static/img/preview/blob-idle-desktop.png");
  assert.equal(e.size, 8);
  assert.equal(e.viewport, "1280x800");
  assert.equal(e.note, "fixture page, not live github.com");
  assert.equal(e.sourceRun, "r");
  assert.match(e.sha256, /^[0-9a-f]{64}$/);
});

test("sourceFromEnv: CI names the run, a local run says so", () => {
  assert.equal(
    sourceFromEnv({ GITHUB_RUN_ID: "7", GITHUB_REPOSITORY: "o/r", GITHUB_SHA: "abc" }).run,
    "https://github.com/o/r/actions/runs/7",
  );
  assert.equal(sourceFromEnv({}).run, "local run (not CI)");
});

test("makeShooter: writes the bytes CDP returned, restores the window, writes the manifest, and records a failure without throwing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shots-"));
  const calls = [];
  const cdp = {
    async send(method) {
      calls.push(method);
      if (method === "Page.captureScreenshot") return { data: PNG.toString("base64") };
      return {};
    },
  };
  const s = makeShooter({
    cdp,
    pageSession: "s",
    outDir: dir,
    sleep: async () => {},
    source: { run: "r", commit: null },
  });
  await s.shoot("blob-idle", { viewports: ["desktop", "mobile"] });
  assert.deepEqual(fs.readFileSync(path.join(dir, "static/img/preview/blob-idle-mobile.png")), PNG);
  assert.equal(calls.at(-2), "Emulation.clearDeviceMetricsOverride");
  const failing = makeShooter({
    cdp: {
      send: async () => {
        throw new Error("boom");
      },
    },
    pageSession: "s",
    outDir: dir,
    sleep: async () => {},
  });
  await failing.shoot("x-y", { viewports: ["desktop"] });
  assert.equal(failing.failures.length, 1);
  const m = s.writeManifest();
  assert.equal(m.images.length, 2);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, "static/img/preview/manifest.json"), "utf8")).note,
    "fixture page, not live github.com",
  );
});
