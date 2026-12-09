import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { type BuiltAsset, measureBuild, roleOf, totalsByRole } from "../scripts/analyzerLoadCost.ts";
import { PY_ENGINE_FILES, PY_WORKER_FILE } from "../src/indexer/py/pyWorkerFiles.ts";

const enc = new TextEncoder();
const a = (p: string, text: string): BuiltAsset => ({ path: p, bytes: enc.encode(text) });

const FIXTURE: BuiltAsset[] = [
  a("manifest.json", '{"background":{"service_worker":"background.js"}}'),
  a("background.js", 'chrome.offscreen.createDocument({url:"offscreen.html"})'),
  a("offscreen.html", '<script type="module" src="/chunks/offscreen-AbC123.js"></script>'),
  a("chunks/offscreen-AbC123.js", `const w=new Worker("/${PY_WORKER_FILE}");${"x".repeat(5000)}`),
  a(PY_WORKER_FILE, `importScripts("/${PY_ENGINE_FILES[0]}","/${PY_ENGINE_FILES[1]}")`),
  a(PY_ENGINE_FILES[0], "e".repeat(2000)),
  a(PY_ENGINE_FILES[1], "t".repeat(3000)),
];

describe("analyzer load cost report", () => {
  it("assigns each analyzer asset to its own role, and everything else to none", () => {
    expect(roleOf("chunks/offscreen-AbC123.js")).toBe("typescript");
    expect(roleOf("analyzerWorker.js")).toBe("typescript");
    expect(roleOf(PY_WORKER_FILE)).toBe("python-worker");
    for (const f of PY_ENGINE_FILES) expect(roleOf(f)).toBe("python-engine");
    for (const p of ["background.js", "lazy.js", "content-scripts/content.js", "chunks/options-X.js", "manifest.json"])
      expect(roleOf(p)).toBe("other");
  });

  it("reports raw and gzip sizes as the bytes give them (level 9)", () => {
    const rows = measureBuild(FIXTURE);
    const engine = rows.find((r) => r.path === PY_ENGINE_FILES[0]);
    expect(engine?.raw).toBe(2000);
    expect(engine?.gzip).toBe(zlib.gzipSync(enc.encode("e".repeat(2000)), { level: 9 }).length);
    expect(engine?.gzip).toBeLessThan(2000);
  });

  it("names the file that references each asset: the worker from the offscreen chunk, the engine from the worker only", () => {
    const by = (p: string) => measureBuild(FIXTURE).find((r) => r.path === p)?.referencedBy;
    expect(by(PY_WORKER_FILE)).toEqual(["chunks/offscreen-AbC123.js"]);
    expect(by(PY_ENGINE_FILES[0])).toEqual([PY_WORKER_FILE]);
    expect(by(PY_ENGINE_FILES[1])).toEqual([PY_WORKER_FILE]);
    expect(by("chunks/offscreen-AbC123.js")).toEqual(["offscreen.html"]);
  });

  it("negative control: the engine is referenced by no TypeScript asset and no HTML or manifest", () => {
    const rows = measureBuild(FIXTURE);
    for (const f of PY_ENGINE_FILES) {
      const refs = rows.find((r) => r.path === f)?.referencedBy ?? [];
      expect(refs).not.toContain("chunks/offscreen-AbC123.js");
      expect(refs.filter((r) => r.endsWith(".html") || r === "manifest.json")).toEqual([]);
    }
  });

  it("an engine-less build has a zero engine total and a non-zero worker total (the default build)", () => {
    const withoutEngine = FIXTURE.filter((x) => roleOf(x.path) !== "python-engine");
    const t = totalsByRole(measureBuild(withoutEngine));
    expect(t["python-engine"]).toEqual({ raw: 0, gzip: 0 });
    expect(t["python-worker"].raw).toBeGreaterThan(0);
    const full = totalsByRole(measureBuild(FIXTURE));
    expect(full["python-engine"].raw).toBe(5000);
  });
});
