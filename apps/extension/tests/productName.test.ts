import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// CIB-6 (founder decision 2026-12-26): the product name shown to users is RefWing. Package ids, the IndexedDB name and analyzer ids
// keep their `codebax` spelling (identity, not display), so this only reads the strings a user can see.
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => fs.readFileSync(path.join(pkgRoot, rel), "utf8");

describe("user-facing product name", () => {
  it("names the extension RefWing in the manifest", () => {
    expect(read("wxt.config.ts")).toMatch(/CHROMIUM_MANIFEST = \{\s*name: "RefWing",/);
  });
  it.each([
    ["entrypoints/options/index.html", /<title>RefWing index storage<\/title>/],
    ["entrypoints/offscreen/index.html", /<title>RefWing offscreen analyzer host<\/title>/],
    ["src/options/view.ts", /el\("h1", "RefWing index storage"\)/],
  ])("shows RefWing in %s", (file, pattern) => {
    expect(read(file)).toMatch(pattern);
  });
  it.each(["entrypoints/options/index.html", "entrypoints/offscreen/index.html", "src/options/view.ts"])(
    "shows no Codebax display name in %s",
    (file) => {
      expect(read(file)).not.toMatch(/Codebax (in Browser|index|offscreen)/);
    },
  );
});
