import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type BuiltFiles, evaluateBuilt, LAZY_ONLY_MARKER } from "./built-gate.ts";
import { EXPECTED_CONTENT_SECURITY_POLICY } from "./extensionPagesCsp.ts";
import {
  BUDGET_GZ_BYTES,
  CHUNK_BUDGET_GZ_BYTES,
  LAZY_CHUNK_BUDGET_GZ_BYTES,
  LAZY_CHUNK_FILE,
  MOBILE_INITIAL_TARGET_GZ_BYTES,
} from "./size-gate.ts";

const CONTENT = "content-scripts/content.js";
const POST = 'noScriptStartedPostMessage:!0;noScriptStartedPostMessage||window.postMessage("x","*");';
const LOAD = 'i=()=>import(Ne.runtime.getURL("/lazy.js"));';
const CHUNK = `(function(){var r=document.${LAZY_ONLY_MARKER}(1,2);return r})();`;

const manifest = (over: Record<string, unknown> = {}) => ({
  manifest_version: 3,
  permissions: ["offscreen"],
  host_permissions: ["https://codeload.github.com/*"],
  content_security_policy: EXPECTED_CONTENT_SECURITY_POLICY,
  content_scripts: [{ matches: ["https://github.com/*"], js: [CONTENT], run_at: "document_idle" }],
  web_accessible_resources: [{ resources: ["lazy.js"], matches: ["https://github.com/*"], use_dynamic_url: true }],
  ...over,
});

/** A fixture build output: file contents by path, and a fake gzip size per file (defaults small). */
const build = (files: Record<string, string>, gz: Record<string, number> = {}): BuiltFiles => ({
  read: (rel) => files[rel] ?? null,
  gzip: (rel) => (rel in files ? (gz[rel] ?? 1000) : null),
});
const goodFiles = (): Record<string, string> => ({ [CONTENT]: POST + LOAD, [LAZY_CHUNK_FILE]: CHUNK });
const errorsOf = (m: unknown, f: BuiltFiles): string => evaluateBuilt(m, f).errors.join("\n");

describe("evaluateBuilt on a fixture build output", () => {
  it("accepts a bootstrap that loads a separate, self-contained lazy.js and reports sizes separately", () => {
    const r = evaluateBuilt(manifest(), build(goodFiles(), { [CONTENT]: 3244, [LAZY_CHUNK_FILE]: 2100 }));
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.bootstrapGz).toBe(3244);
    expect(r.lazyGz).toBe(2100);
    expect(r.lines.join("\n")).toContain("bootstrap content-scripts/content.js = 3244 B gzip");
    expect(r.lines.join("\n")).toContain("lazy chunk (deferred, not loaded on page load) lazy.js = 2100 B gzip");
    expect(r.lines.join("\n")).toContain("initial JS on page load = 3244 B gzip");
  });

  it("fails when lazy.js is missing from the build", () => {
    const { [LAZY_CHUNK_FILE]: _gone, ...rest } = goodFiles();
    expect(errorsOf(manifest(), build(rest))).toContain("web accessible lazy chunk is missing");
  });
  it("fails when the manifest lists a different or extra WAR resource", () => {
    const war = (resources: string[]) => [{ resources, matches: ["https://github.com/*"], use_dynamic_url: true }];
    for (const resources of [["lazy.js", "offscreen.html"], ["background.js"], ["*"], ["assets/x.js"]])
      expect(errorsOf(manifest({ web_accessible_resources: war(resources) }), build(goodFiles()))).toContain(
        "web_accessible_resources resources must be exactly",
      );
  });
  it("fails when WAR has no use_dynamic_url, extension_ids or extra origins", () => {
    const w = (e: Record<string, unknown>) => [{ resources: ["lazy.js"], matches: ["https://github.com/*"], ...e }];
    expect(errorsOf(manifest({ web_accessible_resources: w({}) }), build(goodFiles()))).toContain("use_dynamic_url");
    expect(
      errorsOf(
        manifest({ web_accessible_resources: w({ use_dynamic_url: true, extension_ids: ["*"] }) }),
        build(goodFiles()),
      ),
    ).toContain("extension_ids");
    expect(
      errorsOf(
        manifest({ web_accessible_resources: w({ use_dynamic_url: true, matches: ["<all_urls>"] }) }),
        build(goodFiles()),
      ),
    ).toContain("matches must be exactly");
  });
  it("fails when the permission set grows (scripting) or changes", () => {
    expect(errorsOf(manifest({ permissions: ["offscreen", "scripting"] }), build(goodFiles()))).toContain(
      "permissions must be exactly",
    );
  });

  describe("self-containment of lazy.js", () => {
    it.each([
      ["a dynamic import()", `${CHUNK}import("./chunks/x.js");`, "must not contain import()"],
      ["a static import", `import{a}from"./chunks/x.js";${CHUNK}`, "static import"],
      ["a fetch", `${CHUNK}fetch(u);`, "network"],
      ["eval", `${CHUNK}eval(x);`, "eval"],
      ["a URL", `${CHUNK}var u="https://example.test/a";`, "must not contain the URL https://example.test/a"],
      ["a token", `${CHUNK}var t="${["gh", "p_", "abcdefghijklmnopqrstuvwxyz0123456789"].join("")}";`, "credential"],
      ["the offscreen document", `${CHUNK}var f="offscreen.html";`, "private extension files"],
      ["TypeScript compiler residue", `${CHUNK}ts.createProgram(a);`, "TypeScript compiler residue"],
    ])("fails on %s", (_n, chunk, fragment) => {
      expect(errorsOf(manifest(), build({ ...goodFiles(), [LAZY_CHUNK_FILE]: chunk }))).toContain(fragment);
    });
    it("fails when lazy.js is not the chunk (marker absent)", () => {
      expect(errorsOf(manifest(), build({ ...goodFiles(), [LAZY_CHUNK_FILE]: "(function(){})();" }))).toContain(
        "does not contain the lazy chunk code",
      );
    });
  });

  describe("the bootstrap loads the chunk and does not carry it", () => {
    it("fails when the chunk code is inlined back into content.js (regression)", () => {
      const files = { ...goodFiles(), [CONTENT]: POST + LOAD + CHUNK };
      expect(errorsOf(manifest(), build(files))).toContain("must not be inlined");
    });
    it("fails when content.js has no lazy import (the chunk would never load)", () => {
      expect(errorsOf(manifest(), build({ ...goodFiles(), [CONTENT]: POST }))).toContain("exactly once, found 0");
    });
    it("fails on two lazy imports", () => {
      expect(errorsOf(manifest(), build({ ...goodFiles(), [CONTENT]: POST + LOAD + LOAD }))).toContain(
        "more than one lazy chunk import()",
      );
    });
    it.each([
      ["a computed import()", "import(u);"],
      ["a remote import()", 'import("https://evil.example/a.js");'],
      ["another extension file", 'import(Ne.runtime.getURL("/background.js"));'],
      ["a literal local chunk", 'import("./chunks/x.js");'],
    ])("fails on %s next to the lazy import", (_n, extra) => {
      expect(errorsOf(manifest(), build({ ...goodFiles(), [CONTENT]: POST + LOAD + extra }))).toContain(
        "other than the lazy chunk getURL import",
      );
    });
    it("fails when lazy.js is also declared as a content script", () => {
      const m = manifest({
        content_scripts: [{ matches: ["https://github.com/*"], js: [CONTENT, LAZY_CHUNK_FILE] }],
      });
      expect(errorsOf(m, build(goodFiles()))).toContain("must not be declared as a content script");
    });
  });

  describe("each check fails independently", () => {
    it("mobile initial target: a bootstrap over 30 KiB is reported against the target", () => {
      const r = evaluateBuilt(manifest(), build(goodFiles(), { [CONTENT]: MOBILE_INITIAL_TARGET_GZ_BYTES + 1 }));
      expect(r.errors.join("\n")).toContain(`exceeds the ${MOBILE_INITIAL_TARGET_GZ_BYTES} B mobile target`);
    });
    it("a bootstrap at its own budget is not reported against the mobile target", () => {
      const r = evaluateBuilt(manifest(), build(goodFiles(), { [CONTENT]: BUDGET_GZ_BYTES }));
      expect(r.errors.join("\n")).not.toContain("mobile target");
    });
    it("combined bootstrap + chunk budget: reported with the 50 KiB limit even when each part is within its own", () => {
      const files = build(goodFiles(), { [CONTENT]: BUDGET_GZ_BYTES, [LAZY_CHUNK_FILE]: CHUNK_BUDGET_GZ_BYTES });
      const text = errorsOf(manifest(), files);
      expect(text).toContain(`exceed the ${CHUNK_BUDGET_GZ_BYTES} B budget`);
      expect(text).toContain("chunk-only budget");
    });
    it("combined budget at exactly 50 KiB is not reported by the combined check", () => {
      const lazy = CHUNK_BUDGET_GZ_BYTES - BUDGET_GZ_BYTES;
      const text = errorsOf(manifest(), build(goodFiles(), { [CONTENT]: BUDGET_GZ_BYTES, [LAZY_CHUNK_FILE]: lazy }));
      expect(text).not.toContain(`exceed the ${CHUNK_BUDGET_GZ_BYTES} B budget`);
    });
    it("a malformed content_scripts shape fails closed with only the shape errors", () => {
      for (const bad of [{ content_scripts: {} }, { content_scripts: [{ js: "x" }] }, { content_scripts: ["x"] }]) {
        const r = evaluateBuilt(manifest(bad), build(goodFiles()));
        expect(r.ok).toBe(false);
        expect(r.errors.length).toBeGreaterThan(0);
        expect(r.lines).toEqual([]);
        expect(r.bootstrapGz).toBe(0);
      }
    });
    it("a manifest that is not an object fails closed", () => {
      expect(evaluateBuilt(null, build(goodFiles())).ok).toBe(false);
      expect(evaluateBuilt("x", build(goodFiles())).ok).toBe(false);
    });
  });

  describe("comment-hidden imports do not bypass the bundle checks", () => {
    it("content.js: import with a comment before the parenthesis is still a foreign import", () => {
      for (const extra of ["import/*x*/(u);", "import //x\n(u);"])
        expect(errorsOf(manifest(), build({ ...goodFiles(), [CONTENT]: POST + LOAD + extra }))).toContain(
          "other than the lazy chunk getURL import",
        );
    });
    it("lazy.js: import with a comment before the parenthesis is still an import", () => {
      for (const extra of ["import/*x*/(u);", "import //x\n(u);"])
        expect(errorsOf(manifest(), build({ ...goodFiles(), [LAZY_CHUNK_FILE]: CHUNK + extra }))).toContain(
          "must not contain import()",
        );
    });
  });

  describe("regex-literal hostile output does not pass (comment openers inside regex literals)", () => {
    it("content.js: a foreign import after a regex ending in an escaped slash fails", () => {
      const files = { ...goodFiles(), [CONTENT]: `${POST}${LOAD}var r=/a\\//;import(u);` };
      expect(errorsOf(manifest(), build(files))).toContain("other than the lazy chunk getURL import");
    });
    it("lazy.js: import, eval and fetch hidden behind regex comment openers fail", () => {
      const chunk = `${CHUNK}var r=/[/*]/;import(u);eval("1");fetch(u);var q=/[*/]/;`;
      const text = errorsOf(manifest(), build({ ...goodFiles(), [LAZY_CHUNK_FILE]: chunk }));
      expect(text).toContain("must not contain import()");
      expect(text).toContain("eval/Function");
      expect(text).toContain("network");
    });
    it("the legit bootstrap with regex literals before the load still passes", () => {
      const files = { ...goodFiles(), [CONTENT]: `${POST}var r=/\\//g;var q=/[/*]/;${LOAD}` };
      expect(evaluateBuilt(manifest(), build(files)).errors).toEqual([]);
    });
  });

  describe("budgets", () => {
    it("accepts the bootstrap at exactly 5 KiB and rejects one byte more", () => {
      expect(evaluateBuilt(manifest(), build(goodFiles(), { [CONTENT]: BUDGET_GZ_BYTES })).ok).toBe(true);
      expect(errorsOf(manifest(), build(goodFiles(), { [CONTENT]: BUDGET_GZ_BYTES + 1 }))).toContain("exceed the");
    });
    it("accepts the chunk at its own budget and rejects one byte more", () => {
      expect(evaluateBuilt(manifest(), build(goodFiles(), { [LAZY_CHUNK_FILE]: LAZY_CHUNK_BUDGET_GZ_BYTES })).ok).toBe(
        true,
      );
      expect(errorsOf(manifest(), build(goodFiles(), { [LAZY_CHUNK_FILE]: LAZY_CHUNK_BUDGET_GZ_BYTES + 1 }))).toContain(
        "chunk-only budget",
      );
    });
    it("keeps the 50 KiB bootstrap + chunk budget", () => {
      expect(LAZY_CHUNK_BUDGET_GZ_BYTES).toBeLessThan(CHUNK_BUDGET_GZ_BYTES);
      expect(MOBILE_INITIAL_TARGET_GZ_BYTES).toBe(30 * 1024);
      expect(BUDGET_GZ_BYTES).toBeLessThan(MOBILE_INITIAL_TARGET_GZ_BYTES);
    });
  });
});

describe("real source tree", () => {
  const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const src = (rel: string): string => fs.readFileSync(path.join(pkg, rel), "utf8");
  it("the marker is in the chunk's code and in no bootstrap source", () => {
    expect(src("src/lazy/boot.ts")).toContain(LAZY_ONLY_MARKER);
    for (const f of ["entrypoints/content.ts", "src/intent.ts", "src/routeWatch.ts", "src/githubDom.ts"])
      expect(src(f), f).not.toContain(LAZY_ONLY_MARKER);
  });
  it("content.ts loads the chunk with the one getURL import and nothing else dynamic", () => {
    expect(src("entrypoints/content.ts")).toContain('import(/* @vite-ignore */ browser.runtime.getURL("/lazy.js"))');
    expect(src("entrypoints/content.ts")).not.toMatch(/\.\.\/src\/lazy/);
  });
  it("wxt.config.ts declares exactly the one WAR entry of the lint", () => {
    expect(src("wxt.config.ts")).toContain(
      'web_accessible_resources: [{ resources: ["lazy.js"], matches: ["https://github.com/*"], use_dynamic_url: true }]',
    );
  });
});
