import { describe, expect, it } from "vitest";
import { ANALYZER_WORKER_PATH } from "../analyzer/workerPort.ts";
import { type BuiltFiles, evaluateBuilt, LAZY_ONLY_MARKER } from "./built-gate.ts";
import { EXPECTED_CONTENT_SECURITY_POLICY } from "./extensionPagesCsp.ts";
import {
  ALLOWED_PERMISSIONS,
  ANALYZER_WORKER_FILE,
  BROWSER_PROFILES,
  backgroundErrors,
  backgroundWorkerErrors,
  browserSpecificSettingsErrors,
  lintManifest,
  profileForBrowser,
  TARGET_PROFILES,
  type TargetProfileId,
  uncoveredScriptFiles,
  warErrors,
} from "./manifest-lint.ts";
import { LAZY_CHUNK_FILE } from "./size-gate.ts";

// CIB-152 A3: the firefox target profile is an ADDITIONAL profile. Every chromium assertion below is the pre-existing behaviour
// (no profile argument = chromium); the negative controls prove the chromium profile still refuses Firefox-shaped manifests and the
// firefox profile refuses Chromium-shaped ones.

const CONTENT = "content-scripts/content.js";
const POST = 'noScriptStartedPostMessage:!0;noScriptStartedPostMessage||window.postMessage("x","*");';
const LOAD = 'i=()=>import(Ne.runtime.getURL("/lazy.js"));';
const CHUNK = `(function(){var r=document.${LAZY_ONLY_MARKER}(1,2);return r})();`;
const CLEAN_BG = "const a=1;";
// The Firefox event page constructs the analyzer Worker exactly once (CIB-152, ADR-0008 section 14), as the minifier emits it.
const FF_BG = "const a=1,s=()=>new Worker(`/analyzerWorker.js`);";
const GECKO = {
  id: "codebax-in-browser@codebax.invalid",
  strict_min_version: "147.0",
  data_collection_permissions: { required: ["none"] },
};

const base = {
  manifest_version: 3,
  host_permissions: ["https://codeload.github.com/*"],
  content_security_policy: EXPECTED_CONTENT_SECURITY_POLICY,
  content_scripts: [{ matches: ["https://github.com/*"], js: [CONTENT], run_at: "document_idle" }],
};
const chromium = (over: Record<string, unknown> = {}) => ({
  ...base,
  permissions: ["offscreen"],
  web_accessible_resources: [{ resources: ["lazy.js"], matches: ["https://github.com/*"], use_dynamic_url: true }],
  background: { service_worker: "background.js" },
  ...over,
});
const firefox = (over: Record<string, unknown> = {}) => ({
  ...base,
  permissions: [],
  web_accessible_resources: [{ resources: ["lazy.js"], matches: ["https://github.com/*"] }],
  background: { scripts: ["background.js"] },
  browser_specific_settings: { gecko: GECKO },
  ...over,
});
const files = (over: Record<string, string> = {}): Record<string, string> => ({
  [CONTENT]: POST + LOAD,
  [LAZY_CHUNK_FILE]: CHUNK,
  "background.js": CLEAN_BG,
  ...over,
});
const reader =
  (f: Record<string, string>) =>
  (rel: string): string => {
    const src = f[rel];
    if (src === undefined) throw new Error("file not found");
    return src;
  };
const built = (f: Record<string, string>): BuiltFiles => ({
  read: (rel) => f[rel] ?? null,
  gzip: (rel) => (rel in f ? 1000 : null),
});
const lint = (m: unknown, profile?: TargetProfileId, f = files()) => lintManifest(m, reader(f), profile);
const has = (errors: string[], text: string) => errors.some((e) => e.includes(text));

describe("target profiles and the browser map", () => {
  it("the chromium profile holds exactly the pre-existing constants", () => {
    expect(TARGET_PROFILES.chromium.permissions).toBe(ALLOWED_PERMISSIONS);
    expect(TARGET_PROFILES.chromium).toMatchObject({
      backgroundKey: "service_worker",
      warDynamicUrl: true,
      offscreenDocument: true,
      browserSpecificSettings: false,
    });
    expect(TARGET_PROFILES.firefox).toMatchObject({
      permissions: [],
      backgroundKey: "scripts",
      warDynamicUrl: false,
      offscreenDocument: false,
      browserSpecificSettings: true,
    });
    expect(Object.isFrozen(TARGET_PROFILES)).toBe(true);
  });
  it("maps chrome and edge to chromium and firefox to firefox", () => {
    expect(profileForBrowser("chrome")).toBe("chromium");
    expect(profileForBrowser("edge")).toBe("chromium");
    expect(profileForBrowser("firefox")).toBe("firefox");
    expect(Object.keys(BROWSER_PROFILES).sort()).toEqual(["chrome", "edge", "firefox"]);
  });
  it.each(["safari", "opera", "", "chrome-mv3", "toString", "__proto__", "constructor"])(
    "has no profile for %j (an error, never a default)",
    (b) => {
      expect(() => profileForBrowser(b)).toThrow(/no gate profile/);
    },
  );
});

describe("chromium profile (unchanged assertions)", () => {
  it("accepts the Chromium manifest by default and when named explicitly", () => {
    expect(lint(chromium())).toEqual([]);
    expect(lint(chromium(), "chromium")).toEqual([]);
  });
  it("still demands exactly [offscreen], a dynamic-URL WAR and a service_worker that is linted", () => {
    expect(has(lint(chromium({ permissions: [] })), "permissions must be exactly")).toBe(true);
    expect(has(lint(chromium({ permissions: ["offscreen", "tabs"] })), "permissions must be exactly")).toBe(true);
    const noDyn = [{ resources: ["lazy.js"], matches: ["https://github.com/*"] }];
    expect(has(lint(chromium({ web_accessible_resources: noDyn })), "use_dynamic_url must be true")).toBe(true);
    expect(has(lint(chromium(), undefined, files({ "background.js": "eval('1')" })), "must not use eval")).toBe(true);
    expect(has(lint(chromium(), undefined, files({ "background.js": "" })), "")).toBe(false);
  });

  describe("negative controls: the chromium profile refuses Firefox-shaped manifests", () => {
    it("refuses the whole Firefox manifest", () => {
      const errors = lint(firefox(), "chromium");
      expect(has(errors, "permissions must be exactly")).toBe(true);
      expect(has(errors, 'manifest key "browser_specific_settings" is not on the allowlist')).toBe(true);
      expect(has(errors, "use_dynamic_url must be true")).toBe(true);
      expect(has(errors, "background.scripts is not allowed for the chromium profile")).toBe(true);
    });
    it("refuses the default profile the same way (no profile argument is chromium)", () => {
      expect(lint(firefox())).toEqual(lint(firefox(), "chromium"));
    });
    it("refuses background.scripts, alone or beside service_worker", () => {
      expect(
        has(lint(chromium({ background: { scripts: ["background.js"] } })), "background.scripts is not allowed"),
      ).toBe(true);
      expect(
        has(
          lint(chromium({ background: { service_worker: "background.js", scripts: ["background.js"] } })),
          "background.scripts is not allowed",
        ),
      ).toBe(true);
    });
    it("refuses browser_specific_settings, whatever it holds", () => {
      for (const bss of [{ gecko: GECKO }, {}, { gecko: { id: "a@b" } }, "x", null])
        expect(has(lint(chromium({ browser_specific_settings: bss })), "is not on the allowlist")).toBe(true);
    });
    it("refuses an empty permission list and a WAR entry without use_dynamic_url", () => {
      expect(lint(chromium({ permissions: [] })).length).toBeGreaterThan(0);
      expect(warErrors(firefox() as never, "chromium").length).toBeGreaterThan(0);
    });
    it("counts a scripts-declared file as uncovered, and offscreen.html as covered", () => {
      const all = ["background.js", "offscreen.html", CONTENT, "lazy.js", "options.html"];
      expect(uncoveredScriptFiles(firefox(), [], all)).toEqual([
        expect.stringContaining("build file background.js is not covered"),
      ]);
      expect(uncoveredScriptFiles(chromium(), [], all)).toEqual([]);
    });
    it("refuses a non-string service_worker (an array hides files from the lint) and never covers its files", () => {
      const evil = chromium({ background: { service_worker: ["background.js", "evil.js"] } });
      const f = files({ "evil.js": "eval('1');new Function('x')" });
      expect(has(lint(evil, undefined, f), "background.service_worker must be a string")).toBe(true);
      expect(has(evaluateBuilt(evil, built(f)).errors as string[], "background.service_worker must be a string")).toBe(
        true,
      );
      expect(evaluateBuilt(evil, built(f)).ok).toBe(false);
      for (const sw of [["background.js"], 1, {}, null])
        expect(has(lint(chromium({ background: { service_worker: sw } })), "must be a string")).toBe(true);
      const all = ["background.js", "evil.js", CONTENT, "lazy.js", "options.html", "offscreen.html"];
      expect(uncoveredScriptFiles(evil, [], all)).toEqual([
        expect.stringContaining("build file background.js is not covered"),
        expect.stringContaining("build file evil.js is not covered"),
      ]);
    });
    it("evaluateBuilt on a Firefox manifest fails under the default profile", () => {
      const r = evaluateBuilt(firefox(), built(files()));
      expect(r.ok).toBe(false);
      expect(has([...r.errors], "permissions must be exactly")).toBe(true);
    });
  });

  it("evaluateBuilt accepts the Chromium fixture with and without the profile argument", () => {
    expect(evaluateBuilt(chromium(), built(files())).errors).toEqual([]);
    expect(evaluateBuilt(chromium(), built(files()), "chromium").errors).toEqual([]);
  });
});

describe("firefox profile", () => {
  it("accepts the Firefox manifest with a linted scripts background that constructs the analyzer Worker once", () => {
    const f = files({ "background.js": FF_BG });
    expect(lint(firefox(), "firefox", f)).toEqual([]);
    expect(evaluateBuilt(firefox(), built(f), "firefox").errors).toEqual([]);
  });
  it("lints every background script with the Chromium service worker's rules", () => {
    const m = firefox({ background: { scripts: ["background.js", "extra.js"] } });
    const f = files({ "extra.js": "x=new Function('1')" });
    expect(has(lint(m, "firefox", f), "extra.js must not use eval/new Function")).toBe(true);
    expect(
      has(lint(m, "firefox", files({ "extra.js": CLEAN_BG, "background.js": "eval('1')" })), "background.js must not"),
    ).toBe(true);
    expect(
      has(
        lint(firefox(), "firefox", { ...files(), "background.js": undefined as never }),
        "cannot read declared background script",
      ),
    ).toBe(true);
    const residue = lint(firefox(), "firefox", files({ "background.js": 'import("typescript");' }));
    expect(residue.length).toBeGreaterThan(0);
  });
  describe("negative controls: the firefox profile refuses Chromium-shaped manifests", () => {
    it("refuses the whole Chromium manifest", () => {
      const errors = lint(chromium(), "firefox");
      expect(has(errors, "permissions must be exactly []")).toBe(true);
      expect(has(errors, "use_dynamic_url")).toBe(true);
      expect(has(errors, "background.service_worker is not allowed for the firefox profile")).toBe(true);
      expect(has(errors, "browser_specific_settings must be an object")).toBe(true);
    });
    it("requires an empty permission list, never offscreen", () => {
      expect(has(lint(firefox({ permissions: ["offscreen"] }), "firefox"), "permissions must be exactly []")).toBe(
        true,
      );
      expect(has(lint(firefox({ permissions: undefined }), "firefox"), "permissions must be exactly")).toBe(true);
    });
    it("refuses use_dynamic_url, true or false, and any other WAR deviation", () => {
      for (const v of [true, false]) {
        const war = [{ resources: ["lazy.js"], matches: ["https://github.com/*"], use_dynamic_url: v }];
        expect(has(lint(firefox({ web_accessible_resources: war }), "firefox"), "use_dynamic_url")).toBe(true);
      }
      const bad = [{ resources: ["lazy.js", "background.js"], matches: ["https://github.com/*"] }];
      expect(has(lint(firefox({ web_accessible_resources: bad }), "firefox"), "resources must be exactly")).toBe(true);
      const wide = [{ resources: ["lazy.js"], matches: ["<all_urls>"] }];
      expect(has(lint(firefox({ web_accessible_resources: wide }), "firefox"), "matches must be exactly")).toBe(true);
      expect(warErrors(firefox() as never, "firefox")).toEqual([]);
    });
    it("refuses service_worker and malformed scripts", () => {
      expect(lint(firefox({ background: { service_worker: "background.js" } }), "firefox").length).toBeGreaterThan(0);
      expect(
        has(
          lint(firefox({ background: { scripts: ["background.js"], service_worker: "background.js" } }), "firefox"),
          "background.service_worker is not allowed",
        ),
      ).toBe(true);
      for (const scripts of [[], "background.js", [1], undefined])
        expect(
          has(lint(firefox({ background: { scripts } }), "firefox"), "background.scripts must be a non-empty array"),
        ).toBe(true);
      expect(has(lint(firefox({ background: undefined }), "firefox"), "background.scripts is required")).toBe(true);
      expect(
        has(
          lint(firefox({ background: { scripts: ["background.js"], persistent: true } }), "firefox"),
          'background key "persistent"',
        ),
      ).toBe(true);
    });
    it("keeps the rules both profiles share: CSP, host permissions, content scripts, optional permissions, extra keys", () => {
      expect(
        has(
          lint(firefox({ content_security_policy: { extension_pages: "script-src *" } }), "firefox"),
          "content_security_policy must be exactly",
        ),
      ).toBe(true);
      expect(
        has(lint(firefox({ host_permissions: ["<all_urls>"] }), "firefox"), "host_permissions must be exactly"),
      ).toBe(true);
      expect(
        has(lint(firefox({ optional_permissions: ["tabs"] }), "firefox"), "optional_permissions not allowed"),
      ).toBe(true);
      expect(has(lint(firefox({ externally_connectable: {} }), "firefox"), "is not on the allowlist")).toBe(true);
      expect(
        has(
          lint(firefox({ content_scripts: [{ matches: ["<all_urls>"], js: [CONTENT] }] }), "firefox"),
          "content_scripts must be one entry",
        ),
      ).toBe(true);
      expect(has(lint(firefox({ manifest_version: 2 }), "firefox"), "manifest_version must be 3")).toBe(true);
    });
    it("counts offscreen.html as uncovered and scripts files as covered", () => {
      const all = ["background.js", "offscreen.html", CONTENT, "lazy.js", "options.html", "manifest.json"];
      expect(uncoveredScriptFiles(firefox(), [], all, [], "firefox")).toEqual([
        expect.stringContaining("build file offscreen.html is not covered"),
      ]);
      expect(
        uncoveredScriptFiles(
          firefox(),
          [],
          all.filter((f) => f !== "offscreen.html"),
          [],
          "firefox",
        ),
      ).toEqual([]);
    });
  });
  describe("browser_specific_settings", () => {
    const e = (gecko: Record<string, unknown>) =>
      browserSpecificSettingsErrors({ browser_specific_settings: { gecko } });
    it("accepts the declared shape, including a later Firefox", () => {
      expect(e(GECKO)).toEqual([]);
      expect(e({ ...GECKO, strict_min_version: "152" })).toEqual([]);
      expect(e({ ...GECKO, strict_min_version: "147.0.1" })).toEqual([]);
    });
    it.each([
      ["a missing id", { ...GECKO, id: undefined }, "gecko.id"],
      ["an id that is not name@domain", { ...GECKO, id: "codebax" }, "gecko.id"],
      ["a spaced id", { ...GECKO, id: "a b@c" }, "gecko.id"],
      ["a Firefox below the Navigation API", { ...GECKO, strict_min_version: "146.0" }, "strict_min_version"],
      ["a non-version minimum", { ...GECKO, strict_min_version: "latest" }, "strict_min_version"],
      ["a missing minimum", { ...GECKO, strict_min_version: undefined }, "strict_min_version"],
      ["a numeric minimum", { ...GECKO, strict_min_version: 147 }, "strict_min_version"],
      ["data collection absent", { ...GECKO, data_collection_permissions: undefined }, "data_collection_permissions"],
      [
        "data collection required other",
        { ...GECKO, data_collection_permissions: { required: ["technicalAndInteraction"] } },
        "data_collection_permissions",
      ],
      [
        "data collection with optional",
        { ...GECKO, data_collection_permissions: { required: ["none"], optional: ["x"] } },
        "data_collection_permissions",
      ],
      ["an extra gecko key", { ...GECKO, update_url: "https://x" }, 'gecko key "update_url"'],
    ])("refuses %s", (_name, gecko, text) => {
      expect(has(e(gecko), text)).toBe(true);
    });
    it("refuses other browsers' keys, a non-object value and a missing gecko", () => {
      expect(
        has(browserSpecificSettingsErrors({ browser_specific_settings: { gecko: GECKO, safari: {} } }), 'key "safari"'),
      ).toBe(true);
      expect(
        has(
          browserSpecificSettingsErrors({ browser_specific_settings: { gecko_android: {} } }),
          "gecko must be an object",
        ),
      ).toBe(true);
      expect(has(browserSpecificSettingsErrors({ browser_specific_settings: [] }), "must be an object")).toBe(true);
      expect(has(browserSpecificSettingsErrors({}), "must be an object")).toBe(true);
      expect(
        has(
          lint(firefox({ browser_specific_settings: undefined }), "firefox"),
          "browser_specific_settings must be an object",
        ),
      ).toBe(true);
    });
  });
});

describe("shared background helper", () => {
  it("is silent for a Chromium manifest without a background and requires one for firefox", () => {
    expect(backgroundErrors({}, reader(files()))).toEqual([]);
    expect(has(backgroundErrors({}, reader(files()), "firefox"), "background.scripts is required")).toBe(true);
  });
});

// CIB-152 (ADR-0008 section 14): the Worker analyzer host. An additional firefox-only allowance; chromium gains a tightening (its
// background may reference no Worker at all) and never covers the Worker host bundle.
describe("Worker analyzer host (firefox only)", () => {
  const bg = (src: string) => [{ rel: "background.js", src }];
  it("names the bundle the product builds, under firefox only", () => {
    expect(ANALYZER_WORKER_FILE).toBe(ANALYZER_WORKER_PATH);
    expect(TARGET_PROFILES.firefox.analyzerWorker).toBe(ANALYZER_WORKER_FILE);
    expect(TARGET_PROFILES.chromium.analyzerWorker).toBeNull();
  });
  it("covers analyzerWorker.js under firefox, and leaves it uncovered under chromium (negative control)", () => {
    const all = ["background.js", ANALYZER_WORKER_FILE, "manifest.json"];
    expect(uncoveredScriptFiles(firefox(), [], all, [], "firefox")).toEqual([]);
    expect(uncoveredScriptFiles(chromium(), [], all, [], "chromium").join()).toContain(
      `build file ${ANALYZER_WORKER_FILE} is not covered`,
    );
    expect(uncoveredScriptFiles(chromium(), [], all).join()).toContain(ANALYZER_WORKER_FILE);
  });
  it.each([
    ["a backtick literal", "new Worker(`/analyzerWorker.js`)"],
    ["a double-quoted literal", 'new Worker("/analyzerWorker.js")'],
    ["a single-quoted literal", "new Worker('/analyzerWorker.js')"],
  ])("firefox accepts exactly one construction as %s", (_n, site) => {
    expect(backgroundWorkerErrors(bg(`var s=()=>${site};`), "firefox")).toEqual([]);
  });
  it.each([
    ["no construction", "var a=1;", "exactly once, found 0"],
    ["two constructions", 'new Worker("/analyzerWorker.js");new Worker("/analyzerWorker.js")', "exactly once, found 2"],
    ["another URL", 'new Worker("/other.js")', "other than"],
    ["an options argument", 'new Worker("/analyzerWorker.js",{type:"module"})', "other than"],
    ["a computed URL", "new Worker(u)", "other than"],
    ["a relative URL", 'new Worker("analyzerWorker.js")', "other than"],
    ["a SharedWorker", 'new Worker("/analyzerWorker.js");new SharedWorker("/analyzerWorker.js")', "other than"],
    ["a bare Worker reference", 'new Worker("/analyzerWorker.js");var W=Worker', "other than"],
  ])("negative control: firefox refuses %s", (_n, src, text) => {
    expect(has(backgroundWorkerErrors(bg(src), "firefox"), text)).toBe(true);
  });
  it("firefox counts the one construction across all background files", () => {
    const two = [
      { rel: "a.js", src: 'new Worker("/analyzerWorker.js")' },
      { rel: "b.js", src: 'new Worker("/analyzerWorker.js")' },
    ];
    expect(has(backgroundWorkerErrors(two, "firefox"), "found 2")).toBe(true);
  });
  it.each([
    ["the Firefox host construction", 'new Worker("/analyzerWorker.js")'],
    ["any Worker reference", "var W=Worker"],
    ["a SharedWorker", 'new SharedWorker("/x.js")'],
  ])("negative control: chromium refuses %s in its service worker", (_n, src) => {
    expect(has(backgroundWorkerErrors(bg(src)), "a chromium background must not reference Worker")).toBe(true);
    expect(has(lint(chromium(), "chromium", files({ "background.js": src })), "must not reference Worker")).toBe(true);
  });
  it("chromium accepts a background with no Worker reference (unchanged)", () => {
    expect(backgroundWorkerErrors(bg(CLEAN_BG))).toEqual([]);
    expect(backgroundWorkerErrors(bg("var ServiceWorkerGlobalScope=1;"))).toEqual([]);
  });
  it("firefox refuses a background without the construction through the manifest lint", () => {
    expect(has(lint(firefox(), "firefox"), "exactly once, found 0")).toBe(true);
  });
});
