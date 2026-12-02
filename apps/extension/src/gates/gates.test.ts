import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { lintManifest } from "./manifest-lint.ts";
import { BUDGET_GZ_BYTES, evaluateSize } from "./size-gate.ts";

const GOOD_BUNDLE =
  'const o={noScriptStartedPostMessage:!0};this.options?.noScriptStartedPostMessage||window.postMessage("x","*");';
const good = {
  manifest_version: 3,
  permissions: [],
  content_scripts: [{ matches: ["https://github.com/*"], js: ["content-scripts/content.js"] }],
};
const read = (src: string) => () => src;
const lint = (m: unknown, src = GOOD_BUNDLE) => lintManifest(m, read(src));

describe("lintManifest", () => {
  it("accepts the expected manifest and bundle", () => {
    expect(lint(good)).toEqual([]);
  });
  it.each([
    ["permissions", { ...good, permissions: ["tabs"] }],
    ["host_permissions", { ...good, host_permissions: ["https://*/*"] }],
    ["optional_host_permissions", { ...good, optional_host_permissions: ["https://*/*"] }],
    ["web_accessible_resources", { ...good, web_accessible_resources: [] }],
    ["externally_connectable", { ...good, externally_connectable: { matches: [] } }],
    ["manifest_version", { ...good, manifest_version: 2 }],
    ["content_scripts matches", { ...good, content_scripts: [{ matches: ["<all_urls>"], js: ["a.js"] }] }],
    ["content_scripts count", { ...good, content_scripts: [] }],
  ])("rejects a bad %s", (_name, m) => {
    expect(lint(m).length).toBeGreaterThan(0);
  });
  it("rejects a bundle without the postMessage opt-out (negative control)", () => {
    const errs = lint(
      good,
      'this.options?.noScriptStartedPostMessage||window.postMessage("x","*");noScriptStartedPostMessage:!1',
    );
    expect(errs.join()).toContain("optedOut=false");
  });
  it("rejects an extra, ungated postMessage", () => {
    expect(lint(good, `${GOOD_BUNDLE}window.postMessage(1,"*");`).join()).toContain("postMessage must be opted out");
  });
  it("rejects eval, new Function and network calls in the bundle", () => {
    expect(lint(good, `${GOOD_BUNDLE}eval("1")`).join()).toContain("eval");
    expect(lint(good, `${GOOD_BUNDLE}new Function("1")`).join()).toContain("eval");
    expect(lint(good, `${GOOD_BUNDLE}fetch("x")`).join()).toContain("network");
  });
  it("reports an unreadable declared bundle instead of passing", () => {
    const errs = lintManifest(good, () => {
      throw new Error("ENOENT");
    });
    expect(errs.join()).toContain("cannot read declared content script");
  });
  it("does not crash on a non-object manifest", () => {
    expect(lintManifest(null, read(""))).toEqual(["manifest is not an object"]);
  });
});

describe("evaluateSize", () => {
  const gz = (s: string) => gzipSync(s).length;
  it("passes under budget and reports sizes", () => {
    const r = evaluateSize(good, () => 1500);
    expect(r).toMatchObject({ ok: true, totalGz: 1500 });
  });
  it("fails over budget", () => {
    expect(evaluateSize(good, () => BUDGET_GZ_BYTES + 1).ok).toBe(false);
  });
  it("fails closed when no content script is declared", () => {
    expect(evaluateSize({ manifest_version: 3 }, () => 1).ok).toBe(false);
  });
  it("fails when a declared file is missing", () => {
    expect(evaluateSize(good, () => null).errors.join()).toContain("missing");
  });
  it("sums css as well as js", () => {
    const m = { content_scripts: [{ matches: [], js: ["a.js"], css: ["a.css"] }] };
    expect(evaluateSize(m, () => 100).totalGz).toBe(200);
  });
  it("gzip helper sanity (used by the runner)", () => {
    expect(gz("x".repeat(1000))).toBeLessThan(100);
  });
});
