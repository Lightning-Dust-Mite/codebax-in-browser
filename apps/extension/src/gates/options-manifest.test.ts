import { describe, expect, it } from "vitest";
import { EXPECTED_CONTENT_SECURITY_POLICY } from "./extensionPagesCsp.ts";
import {
  ALLOWED_PERMISSIONS,
  lintManifest,
  OPTIONS_PAGE,
  optionsUiErrors,
  uncoveredScriptFiles,
} from "./manifest-lint.ts";

// ADR-0011 (CIB-33): `options_ui` is the one UI surface the manifest lint allows, and only in one exact shape.

const GOOD_BUNDLE =
  'const o={noScriptStartedPostMessage:!0};this.options?.noScriptStartedPostMessage||window.postMessage("x","*");';
const OPTIONS_UI = { page: "options.html", open_in_tab: true };
const good = {
  manifest_version: 3,
  permissions: ["offscreen"],
  host_permissions: ["https://codeload.github.com/*"],
  content_scripts: [{ matches: ["https://github.com/*"], js: ["content-scripts/content.js"] }],
  web_accessible_resources: [{ resources: ["lazy.js"], matches: ["https://github.com/*"], use_dynamic_url: true }],
  content_security_policy: EXPECTED_CONTENT_SECURITY_POLICY,
  options_ui: OPTIONS_UI,
};
const lint = (m: unknown): string => lintManifest(m, () => GOOD_BUNDLE).join("\n");

describe("lintManifest: options_ui", () => {
  it("accepts the exact shape, and a manifest without options_ui", () => {
    expect(lintManifest(good, () => GOOD_BUNDLE)).toEqual([]);
    const { options_ui: _omitted, ...without } = good;
    expect(lintManifest(without, () => GOOD_BUNDLE)).toEqual([]);
    expect(OPTIONS_PAGE).toBe("options.html");
  });

  it.each([
    ["an extra chrome_style key", { ...OPTIONS_UI, chrome_style: true }, 'options_ui key "chrome_style"'],
    ["an extra browser_style key", { ...OPTIONS_UI, browser_style: false }, 'options_ui key "browser_style"'],
    ["an extra unknown key", { ...OPTIONS_UI, page2: "x.html" }, 'options_ui key "page2"'],
    ["a different page", { ...OPTIONS_UI, page: "popup.html" }, "options_ui page must be exactly"],
    ["a nested page path", { ...OPTIONS_UI, page: "options/index.html" }, "options_ui page must be exactly"],
    ["a parent path", { ...OPTIONS_UI, page: "../options.html" }, "options_ui page must be exactly"],
    ["a leading slash", { ...OPTIONS_UI, page: "/options.html" }, "options_ui page must be exactly"],
    ["a remote page", { ...OPTIONS_UI, page: "https://evil.example/options.html" }, "options_ui page must be exactly"],
    ["a different case", { ...OPTIONS_UI, page: "Options.html" }, "options_ui page must be exactly"],
    ["no page", { open_in_tab: true }, "options_ui page must be exactly"],
    ["open_in_tab false", { ...OPTIONS_UI, open_in_tab: false }, "options_ui open_in_tab must be true"],
    ["open_in_tab absent", { page: "options.html" }, "options_ui open_in_tab must be true"],
    ["open_in_tab as a string", { ...OPTIONS_UI, open_in_tab: "true" }, "options_ui open_in_tab must be true"],
  ])("rejects options_ui with %s", (_name, ui, fragment) => {
    expect(lint({ ...good, options_ui: ui })).toContain(fragment);
  });

  it.each([
    ["a string", "options.html"],
    ["an array", [OPTIONS_UI]],
    ["null", null],
    ["a number", 1],
  ])("rejects options_ui that is %s", (_name, ui) => {
    expect(lint({ ...good, options_ui: ui })).toContain("options_ui must be an object");
  });

  it("still rejects every other UI surface, with or without a valid options_ui", () => {
    expect(lint({ ...good, action: {} })).toContain('key "action"');
    expect(lint({ ...good, action: { default_popup: "popup.html" } })).toContain('key "action"');
    expect(lint({ ...good, side_panel: { default_path: "a.html" } })).toContain('key "side_panel"');
    expect(lint({ ...good, options_page: "options.html" })).toContain('key "options_page"');
    expect(lint({ ...good, chrome_url_overrides: { newtab: "a.html" } })).toContain('key "chrome_url_overrides"');
    expect(lint({ ...good, sandbox: { pages: ["a.html"] } })).toContain('key "sandbox"');
    expect(lint({ ...good, devtools_page: "d.html" })).toContain('key "devtools_page"');
  });

  it("does not widen any permission: the permission rules are unchanged by options_ui", () => {
    expect(ALLOWED_PERMISSIONS).toEqual(["offscreen"]);
    expect(lint({ ...good, permissions: ["offscreen", "storage"] })).toContain("permissions must be exactly");
    expect(lint({ ...good, permissions: ["offscreen", "unlimitedStorage"] })).toContain("permissions must be exactly");
    expect(lint({ ...good, host_permissions: ["https://codeload.github.com/*", "https://github.com/*"] })).toContain(
      "host_permissions must be exactly",
    );
    expect(
      lint({
        ...good,
        web_accessible_resources: [{ ...good.web_accessible_resources[0], resources: ["lazy.js", "options.html"] }],
      }),
    ).toContain("web_accessible_resources resources must be exactly");
  });
});

describe("optionsUiErrors", () => {
  it("is empty when absent or exact", () => {
    expect(optionsUiErrors({})).toEqual([]);
    expect(optionsUiErrors({ options_ui: OPTIONS_UI })).toEqual([]);
  });
  it("reports one problem per violated rule", () => {
    expect(optionsUiErrors({ options_ui: { page: "x.html", open_in_tab: false, extra: 1 } })).toHaveLength(3);
  });
});

describe("uncoveredScriptFiles: the options page", () => {
  const files = ["manifest.json", "options.html", "chunks/options-abc.js", "content-scripts/content.js", "lazy.js"];
  const none: string[] = [];
  const check = (all: string[], optionsScripts?: string[]) =>
    optionsScripts === undefined
      ? uncoveredScriptFiles(good, none, all)
      : uncoveredScriptFiles(good, none, all, optionsScripts);

  it("covers options.html and the scripts the page references", () => {
    expect(check(files, ["/chunks/options-abc.js"])).toEqual([]);
    expect(check(files, ["chunks/options-abc.js"])).toEqual([]);
  });
  it("reports an options script nothing declared (default: no options scripts)", () => {
    expect(check(files).join("\n")).toContain("chunks/options-abc.js");
  });
  it("reports a shared chunk the options page did not reference", () => {
    const shared = [...files, "chunks/snapshot-9f.js"];
    expect(check(shared, ["chunks/options-abc.js"]).join("\n")).toContain("chunks/snapshot-9f.js");
  });
  it("still reports any other html document and stray script", () => {
    const extra = [...files, "popup.html", "stray.js"];
    const out = check(extra, ["chunks/options-abc.js"]).join("\n");
    expect(out).toContain("popup.html");
    expect(out).toContain("stray.js");
  });
});
