// Real product screenshots from the fixture real-Chrome run (CIB-27, Developer Preview docs). Every image is a Page.captureScreenshot of the
// actual extension UI on the fixture page, never drawn, composed, annotated or edited. A manifest records what each one is and where it came
// from. The fixture page is a dated approximation of GitHub's blob page, NOT github.com, and the manifest says so in every entry.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Viewports of the docs slot list. `mobile` is an emulated phone (touch, coarse pointer); it is emulation, not a device. */
export const VIEWPORTS = {
  desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false, touch: false },
  tablet: { width: 820, height: 1180, deviceScaleFactor: 1, mobile: false, touch: false },
  mobile: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, touch: true },
};
export const ALL_VIEWPORTS = Object.keys(VIEWPORTS);
export const PREVIEW_DIR = path.join("static", "img", "preview");
export const SOURCE_NOTE = "fixture page, not live github.com";

/** Slot file name: `<step>-<viewport>.png`. Steps are kebab-case words. */
export function shotFile(step, viewport) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(step)) throw new Error(`bad step name: ${step}`);
  if (!(viewport in VIEWPORTS)) throw new Error(`unknown viewport: ${viewport}`);
  return `${step}-${viewport}.png`;
}

/** One manifest entry for a written image. */
export function manifestEntry({ step, viewport, bytes, source }) {
  const v = VIEWPORTS[viewport];
  return {
    file: `${PREVIEW_DIR.split(path.sep).join("/")}/${shotFile(step, viewport)}`,
    size: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    step,
    viewport: `${v.width}x${v.height}`,
    viewportName: viewport,
    emulatedTouch: v.touch,
    sourceRun: source.run,
    sourceCommit: source.commit,
    note: SOURCE_NOTE,
  };
}

/** The run a capture came from, from the CI environment (local runs say so). */
export function sourceFromEnv(env = process.env) {
  const run = env.GITHUB_RUN_ID
    ? `https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : "local run (not CI)";
  return { run, commit: env.GITHUB_SHA ?? null };
}

/**
 * @param {{cdp: any, pageSession: string, outDir: string, sleep: (ms:number)=>Promise<void>, source?: {run:string, commit:string|null}}} o
 */
export function makeShooter({ cdp, pageSession, outDir, sleep, source = sourceFromEnv() }) {
  const dir = path.join(outDir, PREVIEW_DIR);
  const entries = [];
  const failures = [];
  const apply = async (viewport) => {
    const v = VIEWPORTS[viewport];
    await cdp.send(
      "Emulation.setDeviceMetricsOverride",
      { width: v.width, height: v.height, deviceScaleFactor: v.deviceScaleFactor, mobile: v.mobile },
      pageSession,
      20_000,
    );
    await cdp.send(
      "Emulation.setTouchEmulationEnabled",
      { enabled: v.touch, maxTouchPoints: v.touch ? 5 : 1 },
      pageSession,
      20_000,
    );
  };
  const clear = async () => {
    await cdp.send("Emulation.clearDeviceMetricsOverride", {}, pageSession, 20_000).catch(() => {});
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false }, pageSession, 20_000).catch(() => {});
  };
  return {
    entries,
    failures,
    apply,
    clear,
    /** Capture the page as it is NOW at each viewport, then restore the default window unless `keep`. A failure is recorded, never thrown. */
    async shoot(step, { viewports = ALL_VIEWPORTS, keep = false } = {}) {
      fs.mkdirSync(dir, { recursive: true });
      for (const viewport of viewports) {
        try {
          await apply(viewport);
          await sleep(500); // reflow and repaint under the new size
          const { data } = await cdp.send(
            "Page.captureScreenshot",
            { format: "png", fromSurface: true },
            pageSession,
            30_000,
          );
          const bytes = Buffer.from(data, "base64");
          fs.writeFileSync(path.join(dir, shotFile(step, viewport)), bytes);
          entries.push(manifestEntry({ step, viewport, bytes, source }));
        } catch (e) {
          failures.push({ step, viewport, error: String(e?.message ?? e).slice(0, 200) });
        }
      }
      if (!keep) await clear();
    },
    /** Write manifest.json next to the images; returns it. */
    writeManifest() {
      fs.mkdirSync(dir, { recursive: true });
      const manifest = { schema: 1, note: SOURCE_NOTE, source, images: entries, failures };
      fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
      return manifest;
    },
  };
}
