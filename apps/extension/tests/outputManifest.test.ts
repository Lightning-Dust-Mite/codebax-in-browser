import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildOutputManifest, compareManifests } from "../scripts/outputManifest.ts";

const dirs: string[] = [];
function fixture(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-manifest-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const BASE = { "manifest.json": "{}", "background.js": "a()", "chunks/x.js": "b()" };

describe("extension output before/after comparison (CIB-84)", () => {
  it("lists every file with size and sha256, sorted and recursive", () => {
    const m = buildOutputManifest(fixture(BASE));
    expect(m.map((e) => e.path)).toEqual(["background.js", "chunks/x.js", "manifest.json"]);
    expect(m[0]).toMatchObject({
      size: 3,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });
  it("reports no difference for two identical builds in different directories", () => {
    expect(compareManifests(buildOutputManifest(fixture(BASE)), buildOutputManifest(fixture(BASE)))).toEqual([]);
  });
  it("reports a changed file (negative control: one byte seeded)", () => {
    const diff = compareManifests(
      buildOutputManifest(fixture(BASE)),
      buildOutputManifest(fixture({ ...BASE, "chunks/x.js": "b()//" })),
    );
    expect(diff).toEqual(["changed: chunks/x.js (3 -> 5 bytes)"]);
  });
  it("reports an added and a removed file (negative controls)", () => {
    const { "chunks/x.js": _gone, ...rest } = BASE;
    const diff = compareManifests(
      buildOutputManifest(fixture(BASE)),
      buildOutputManifest(fixture({ ...rest, "chunks/react.js": "r()" })),
    );
    expect(diff).toEqual(["added: chunks/react.js", "removed: chunks/x.js"]);
  });
});
