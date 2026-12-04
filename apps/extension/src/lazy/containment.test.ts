import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lintChunk } from "../gates/manifest-lint.ts";

// TEMPORARY CONTAINMENT (CIB-27): lazy.js may not contain an extension API until lintChunk allows the one approved shard-request call
// (ADR-0009 T-L3). This guard applies lintChunk's own extension-API rule to every source file the lazy chunk is built from, so a
// `chrome.*`, `browser.*` or `.runtime` reference that reappears fails here, before the build gate does. It edits no gate.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHUNK_SOURCES = [
  "intent.ts",
  "route.ts",
  "routeWatch.ts",
  "githubDom.ts",
  "messages.ts",
  "defShard.ts",
  ...fs
    .readdirSync(path.join(SRC, "lazy"))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => `lazy/${f}`),
];
const apiErrors = (src: string) => lintChunk(src).filter((e) => e.includes("extension APIs"));

describe("lazy chunk containment", () => {
  it.each(CHUNK_SOURCES)("%s references no extension API", (file) => {
    expect(apiErrors(fs.readFileSync(path.join(SRC, file), "utf8"))).toEqual([]);
  });

  it("negative control: the check does fire on an extension API reference", () => {
    expect(apiErrors("const p = { sendMessage: (m) => chrome.runtime.sendMessage(m) };")).not.toEqual([]);
    expect(apiErrors("browser.runtime.getURL('/x')")).not.toEqual([]);
  });
});
