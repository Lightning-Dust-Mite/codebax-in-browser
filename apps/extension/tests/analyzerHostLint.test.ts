import { describe, expect, it } from "vitest";
import { analyzerHostProblems } from "../scripts/analyzerHostLint.ts";
import { LIB_BLOB_MAGIC } from "../src/indexer/ts/libCodec.ts";

// CIB-152: the Firefox Worker analyzer host bundle check of check-built, on fixture builds. A clean fixture is the shape the offscreen
// lint accepts without the compiler (one literal nested Worker site, honoured against a verified pyWorker.js) plus the lib marker.
const SITE = 'new Worker("/pyWorker.js")';
const CLEAN = `(function(){"use strict";var L="${LIB_BLOB_MAGIC}x";var f=()=>${SITE};})();`;
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const run = (files: Record<string, string>, profile: "chromium" | "firefox" = "firefox", pyWorkerVerified = true) => {
  const lines: string[] = [];
  const errors = analyzerHostProblems({
    profile,
    readFile: (rel) => (rel in files ? enc(files[rel] as string) : null),
    installedTypescript: { version: "x", librarySha256: "y" },
    pyWorkerVerified,
    log: (l) => lines.push(l),
  });
  return { errors, lines };
};

describe("analyzerHostProblems (firefox Worker host bundle)", () => {
  it("accepts a clean host bundle and logs ok", () => {
    const { errors, lines } = run({ "analyzerWorker.js": CLEAN });
    expect(errors).toEqual([]);
    expect(lines.at(-1)).toBe("analyzer host bundle lint (firefox): ok (analyzerWorker.js)");
  });
  it("requires the bundle under firefox (negative control)", () => {
    expect(run({}).errors).toEqual(["analyzerWorker.js (the firefox analyzer host) is missing from the build"]);
  });
  it.each([
    ["fetch", "fetch('https://evil.example/')"],
    ["XMLHttpRequest", "new XMLHttpRequest()"],
    ["WebSocket", "new WebSocket('wss://x')"],
    ["eval", "eval('1')"],
    ["a second Worker site", SITE],
    ["a remote import", "import('https://evil.example/x.js')"],
  ])("negative control: refuses an injected %s", (_n, injected) => {
    const src = CLEAN.replace("var f=", `${injected};var f=`);
    const { errors, lines } = run({ "analyzerWorker.js": src });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => e.startsWith("analyzerWorker.js: "))).toBe(true);
    expect(lines.at(-1)).toBe("analyzer host bundle lint (firefox): FAIL (analyzerWorker.js)");
  });
  it("refuses the nested Worker site when pyWorker.js is not verified", () => {
    expect(run({ "analyzerWorker.js": CLEAN }, "firefox", false).errors.length).toBeGreaterThan(0);
  });
  it("refuses a bundle without the packed lib files", () => {
    const { errors } = run({ "analyzerWorker.js": CLEAN.replace(LIB_BLOB_MAGIC, "nolibs") });
    expect(errors).toContain("analyzerWorker.js does not contain the packed TypeScript lib files");
  });
  it("refuses a bundle over the offscreen size budget", () => {
    const big = CLEAN.replace("var f=", `var pad="${"x".repeat(4_900_000)}";var f=`);
    expect(run({ "analyzerWorker.js": big }).errors.join()).toMatch(/budget/);
  });
  it("does nothing under chromium, which has no Worker host", () => {
    expect(run({ "analyzerWorker.js": "fetch('x')" }, "chromium")).toEqual({ errors: [], lines: [] });
    expect(run({}, "chromium").errors).toEqual([]);
  });
});

describe("check-built wiring", () => {
  it("calls analyzerHostProblems unconditionally, at top level, so a firefox build cannot skip the host lint", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../scripts/check-built.ts", import.meta.url), "utf8");
    expect(src.match(/analyzerHostProblems\(/g)).toHaveLength(1);
    expect(src).toMatch(/\noffscreenErrors\.push\(\n {2}\.\.\.analyzerHostProblems\(\{\n {4}profile,/);
  });
});
