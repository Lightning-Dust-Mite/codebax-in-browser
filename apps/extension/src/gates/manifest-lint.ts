import { PY_ENGINE_FILES, PY_WORKER_FILE } from "../indexer/py/pyWorkerFiles.ts";
import { bundleResidue, typescriptResidue } from "./boundaries.ts";
import { cloudOptionalHostPattern } from "./cloudApiOrigin.ts";
import { expectedContentSecurityPolicyFor } from "./extensionPagesCsp.ts";
import { scanImports } from "./import-scan.ts";

// Manifest/bundle lint (threat model T6, T11): the built extension must request exactly what ADR-0002 allows.
// Pure functions so each rule has a unit test with a negative control. This is lint, not a security control:
// the bundle checks are substring/regex based and can be bypassed by obfuscation.

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Top-level manifest keys the build may emit. Everything else (declarative_net_request, sandbox, side_panel, action, commands,
 * options_page, ...) fails closed. `content_security_policy` is allowed only with exactly the value in extensionPagesCsp.ts (checked in
 * lintManifest). `options_ui` (CIB-33, ADR-0011) is the one UI surface, shape-checked by `optionsUiErrors`.
 */
export const ALLOWED_TOP_LEVEL_KEYS: readonly string[] = [
  "manifest_version",
  "name",
  "description",
  "version",
  "version_name",
  "background",
  "content_scripts",
  "permissions",
  "host_permissions",
  "optional_host_permissions",
  "content_security_policy",
  "web_accessible_resources",
  "options_ui",
];
/** Fields a content_scripts entry may carry; `exclude_matches`, `world`, `all_frames`, `match_origin_as_fallback`, globs etc. are rejected. */
const ALLOWED_CONTENT_SCRIPT_KEYS = ["matches", "js", "css", "run_at"];

const ALLOWED_MATCHES = ["https://github.com/*"];
/** ADR-0009: the only file the page may be able to request. Must equal `LAZY_CHUNK_FILE` in size-gate.ts (asserted by a test). */
export const LAZY_CHUNK_WAR_RESOURCE = "lazy.js";
const ALLOWED_WAR_ENTRY_KEYS = ["resources", "matches", "use_dynamic_url"];

/**
 * ADR-0009 web_accessible_resources allowlist: REQUIRED, and exactly one entry `{resources: ["lazy.js"], matches: ["https://github.com/*"],
 * use_dynamic_url: true}` (the build emits it since CIB-29; it ships together with the built-output chunk checks in built-gate.ts).
 * Anything else fails closed: absent, other or wildcard resources, more origins, `extension_ids`, a missing or non-true
 * `use_dynamic_url`, extra entries, string (MV2) entries.
 */
export function warErrors(manifest: Json, profile: TargetProfileId = "chromium"): string[] {
  const dynamicUrl = TARGET_PROFILES[profile].warDynamicUrl;
  const war = manifest["web_accessible_resources"];
  if (war === undefined)
    return ["web_accessible_resources is required: exactly the allowlisted lazy chunk entry (ADR-0009)"];
  if (!Array.isArray(war) || war.length !== 1)
    return ["web_accessible_resources must be exactly one allowlisted entry (ADR-0009)"];
  const entry: unknown = war[0];
  if (!isObj(entry)) return ["web_accessible_resources entry must be an object (ADR-0009)"];
  const errors: string[] = [];
  for (const key of Object.keys(entry))
    if (
      !(dynamicUrl ? ALLOWED_WAR_ENTRY_KEYS : ALLOWED_WAR_ENTRY_KEYS.filter((k) => k !== "use_dynamic_url")).includes(
        key,
      )
    )
      errors.push(`web_accessible_resources entry key "${key}" is not allowed`);
  if (!sameJson(entry["resources"], [LAZY_CHUNK_WAR_RESOURCE]))
    errors.push(`web_accessible_resources resources must be exactly ${JSON.stringify([LAZY_CHUNK_WAR_RESOURCE])}`);
  if (!sameJson(entry["matches"], ALLOWED_MATCHES))
    errors.push(`web_accessible_resources matches must be exactly ${JSON.stringify(ALLOWED_MATCHES)}`);
  if (dynamicUrl && entry["use_dynamic_url"] !== true)
    errors.push("web_accessible_resources use_dynamic_url must be true");
  return errors;
}
/** ADR-0011: the options page's published path. The built page (and the scripts it loads) are linted by options-gate.ts. */
export const OPTIONS_PAGE = "options.html";
const ALLOWED_OPTIONS_UI_KEYS = ["page", "open_in_tab"];

/**
 * ADR-0011 `options_ui`: absent, or exactly `{page: "options.html", open_in_tab: true}`. Optional here so a manifest without the page
 * stays valid for unit fixtures; the built-output gate (options-gate.ts) requires it. Any other key (`chrome_style`, `browser_style`),
 * another or non-string page (remote URL, `../`, a different file), a missing or non-true `open_in_tab`, and a non-object value are errors.
 * `options_page` (the legacy key) is not on the top-level allowlist, so it fails there.
 */
export function optionsUiErrors(manifest: Json): string[] {
  const ui = manifest["options_ui"];
  if (ui === undefined) return [];
  if (!isObj(ui)) return ["options_ui must be an object (ADR-0011)"];
  const errors: string[] = [];
  for (const key of Object.keys(ui))
    if (!ALLOWED_OPTIONS_UI_KEYS.includes(key)) errors.push(`options_ui key "${key}" is not allowed`);
  if (ui["page"] !== OPTIONS_PAGE) errors.push(`options_ui page must be exactly ${JSON.stringify(OPTIONS_PAGE)}`);
  if (ui["open_in_tab"] !== true) errors.push("options_ui open_in_tab must be true");
  return errors;
}

// Founder decision 2026-12-03 (ADR-0002): exactly these, nothing broader. Exact-list comparison, so any extra entry fails closed.
export const ALLOWED_PERMISSIONS: readonly string[] = ["offscreen"];
export const ALLOWED_HOST_PERMISSIONS: readonly string[] = ["https://codeload.github.com/*"];

/**
 * CIB-152 (ADR-0008 12.5): target profiles. `chromium` holds the constants above and is what every call without a profile means; the
 * `firefox` profile is an ADDITIONAL profile, never a relaxation: each Chromium assertion applies unchanged under `chromium`, and the
 * rules a profile does not name (CSP, content scripts, host permissions, bundle residue, eval) are identical for both.
 */
export type TargetProfileId = "chromium" | "firefox";
export interface TargetProfile {
  readonly id: TargetProfileId;
  readonly permissions: readonly string[];
  /** The only `background` key: `service_worker` (Chromium) or `scripts` (a Firefox event page). The other one is a shape error. */
  readonly backgroundKey: "service_worker" | "scripts";
  /** Chromium requires `use_dynamic_url: true` on the WAR entry; Firefox has no such key (random per-install UUID origins) and refuses it. */
  readonly warDynamicUrl: boolean;
  /** Whether a built `offscreen.html` and the `offscreen` permission belong to the target (Firefox has no offscreen API). */
  readonly offscreenDocument: boolean;
  /** Whether `browser_specific_settings` (shape-checked by `browserSpecificSettingsErrors`) is allowed at all. */
  readonly browserSpecificSettings: boolean;
  /**
   * The analyzer host bundle a Worker-host target builds instead of the offscreen document (ADR-0008 section 14), or null. When set,
   * that file is covered only under this profile (judged by the offscreen lint profile in check-built), and the background must
   * construct it exactly once; when null, the file is uncovered and the background must construct no Worker at all.
   */
  readonly analyzerWorker: string | null;
}
/** The Firefox analyzer host bundle (entrypoints/analyzerWorker.ts, built for Firefox only). */
export const ANALYZER_WORKER_FILE = "analyzerWorker.js";
export const TARGET_PROFILES: Readonly<Record<TargetProfileId, TargetProfile>> = Object.freeze({
  chromium: Object.freeze({
    id: "chromium",
    permissions: ALLOWED_PERMISSIONS,
    backgroundKey: "service_worker",
    warDynamicUrl: true,
    offscreenDocument: true,
    browserSpecificSettings: false,
    analyzerWorker: null,
  }),
  firefox: Object.freeze({
    id: "firefox",
    permissions: [],
    backgroundKey: "scripts",
    warDynamicUrl: false,
    offscreenDocument: false,
    browserSpecificSettings: true,
    analyzerWorker: ANALYZER_WORKER_FILE,
  }),
});
/** WXT browser name -> gate profile. Any browser not listed has no profile and is an error (no Safari or Opera artifact by accident). */
export const BROWSER_PROFILES: Readonly<Record<string, TargetProfileId>> = Object.freeze({
  chrome: "chromium",
  edge: "chromium",
  firefox: "firefox",
});
export function profileForBrowser(browser: string): TargetProfileId {
  const id = Object.hasOwn(BROWSER_PROFILES, browser) ? BROWSER_PROFILES[browser] : undefined;
  if (id === undefined)
    throw new Error(
      `no gate profile for browser ${JSON.stringify(browser)} (known: ${Object.keys(BROWSER_PROFILES).join(", ")})`,
    );
  return id;
}
/** First Firefox with the Navigation API (ADR-0008 C8); the profile accepts any `strict_min_version` major at or above it. */
export const FIREFOX_MIN_STRICT_MAJOR = 147;
const GECKO_KEYS = ["id", "strict_min_version", "data_collection_permissions"];

/**
 * Firefox `browser_specific_settings`: exactly `{gecko: {id, strict_min_version, data_collection_permissions}}`. `id` is an
 * `name@domain` string (MV3 signing requires one), `strict_min_version` a Firefox version whose major is at least 147, and
 * `data_collection_permissions` exactly `{required: ["none"]}` (the add-on collects nothing, ADR-0002). Other browsers' keys
 * (`safari`, `gecko_android`, ...) and extra gecko keys are errors. Under the chromium profile the key is not allowed at all.
 */
export function browserSpecificSettingsErrors(manifest: Json): string[] {
  const bss = manifest["browser_specific_settings"];
  if (!isObj(bss)) return ["browser_specific_settings must be an object"];
  const errors: string[] = [];
  for (const key of Object.keys(bss))
    if (key !== "gecko") errors.push(`browser_specific_settings key "${key}" is not allowed (gecko only)`);
  const gecko = bss["gecko"];
  if (!isObj(gecko)) return [...errors, "browser_specific_settings.gecko must be an object"];
  for (const key of Object.keys(gecko))
    if (!GECKO_KEYS.includes(key)) errors.push(`browser_specific_settings.gecko key "${key}" is not allowed`);
  const id = gecko["id"];
  if (typeof id !== "string" || !/^[^@\s]+@[^@\s]+$/.test(id))
    errors.push("browser_specific_settings.gecko.id must be a name@domain string");
  const min = gecko["strict_min_version"];
  const major = typeof min === "string" ? /^(\d{1,4})(?:\.\d{1,4}){0,2}$/.exec(min)?.[1] : undefined;
  if (major === undefined || Number(major) < FIREFOX_MIN_STRICT_MAJOR)
    errors.push(
      `browser_specific_settings.gecko.strict_min_version must be a version of at least ${FIREFOX_MIN_STRICT_MAJOR}`,
    );
  if (!sameJson(gecko["data_collection_permissions"], { required: ["none"] }))
    errors.push('browser_specific_settings.gecko.data_collection_permissions must be exactly {"required":["none"]}');
  return errors;
}

/** Shape problems in `content_scripts`. Anything unexpected is an error: the gates must fail closed, never filter it away. */
export function contentScriptShapeErrors(manifest: unknown): string[] {
  if (!isObj(manifest)) return ["manifest is not an object"];
  const cs = manifest["content_scripts"];
  if (cs === undefined) return [];
  if (!Array.isArray(cs)) return ["content_scripts must be an array"];
  const errors: string[] = [];
  (cs as unknown[]).forEach((entry: unknown, i) => {
    if (!isObj(entry)) {
      errors.push(`content_scripts[${i}] must be an object`);
      return;
    }
    for (const kind of ["js", "css"] as const) {
      const v = entry[kind];
      if (v === undefined) continue;
      if (!Array.isArray(v) || !(v as unknown[]).every((f) => typeof f === "string"))
        errors.push(`content_scripts[${i}].${kind} must be an array of strings`);
    }
  });
  return errors;
}

/** Declared file names; call only after `contentScriptShapeErrors` returned no errors (otherwise malformed values are skipped). */
export function contentScriptFiles(manifest: unknown, kinds: readonly ("js" | "css")[]): string[] {
  if (!isObj(manifest)) return [];
  const cs: unknown = manifest["content_scripts"];
  if (!Array.isArray(cs)) return [];
  const files: string[] = [];
  for (const entry of cs as unknown[]) {
    if (!isObj(entry)) continue;
    for (const kind of kinds) {
      const v = entry[kind];
      if (Array.isArray(v)) for (const f of v as unknown[]) if (typeof f === "string") files.push(f);
    }
  }
  return files;
}

/**
 * ADR-0009: the only `import()` a built content script may contain is the lazy chunk's WAR load, `import(<alias>.runtime.getURL("/lazy.js"))`
 * (the minifier renames `browser`, so any identifier path is accepted for the alias). At most one. A literal local import, a remote or
 * computed specifier, a second call and a static `import` statement are errors. Lint, not proof: obfuscated forms are not detected.
 * Detection is the linear scanner in import-scan.ts on the RAW text (comment-tolerant, never deletes code, never backtracks): a naive
 * comment stripper is fooled by a `//` or a block-comment opener inside a regex literal, and comment-tolerant regexes are ReDoS-able.
 * Conservative: an `import(` that sits inside a string or comment is reported too; minified production output carries none.
 */
const LAZY_LOAD_ARGS = /\(\s*[\w$]+(?:\.[\w$]+)*\.runtime\.getURL\(\s*(["'\x60])\/lazy\.js\1\s*\)\s*\)/y;
/** Dynamic `import(...)` sites, and how many of them are exactly the lazy chunk load. */
function dynamicImports(src: string): { calls: number; lazyLoads: number } {
  const sites = scanImports(src);
  let lazyLoads = 0;
  for (const site of sites.dynamic) {
    LAZY_LOAD_ARGS.lastIndex = site.paren;
    if (LAZY_LOAD_ARGS.test(src)) lazyLoads++;
  }
  return { calls: sites.dynamic.length, lazyLoads };
}

export function contentImportProblems(src: string): string[] {
  const problems: string[] = [];
  const { calls, lazyLoads } = dynamicImports(src);
  if (calls > lazyLoads)
    problems.push("content script contains an import() other than the lazy chunk getURL import (ADR-0009)");
  if (lazyLoads > 1) problems.push("content script contains more than one lazy chunk import()");
  if (scanImports(src).static.length > 0) problems.push("content script contains a static import statement");
  return problems;
}

/** Number of lazy chunk `import(getURL("/lazy.js"))` calls in a built content script (the bootstrap must have exactly one). Raw text: a commented-out copy counts too (conservative for the "at most one" rule). */
export function lazyImportCount(src: string): number {
  return dynamicImports(src).lazyLoads;
}

/**
 * The background bundles are always loaded too: they must not carry the analyzer, Node modules or tooling (ADR-0006) or eval. One helper
 * for both profiles, so a Firefox `scripts` background gets exactly the rules the Chromium `service_worker` gets. The key the profile does
 * not use is a shape error (chromium + `scripts`, firefox + `service_worker`), never silently ignored.
 */
export function backgroundErrors(
  manifest: Json,
  readBundle: (rel: string) => string,
  profile: TargetProfileId = "chromium",
): string[] {
  const key = TARGET_PROFILES[profile].backgroundKey;
  const other = key === "service_worker" ? "scripts" : "service_worker";
  const background = manifest["background"];
  if (!isObj(background)) return profile === "firefox" ? [`background.${key} is required (a Firefox event page)`] : [];
  const errors: string[] = [];
  if (background[other] !== undefined)
    errors.push(`background.${other} is not allowed for the ${profile} profile (only ${key})`);
  const declared = background[key];
  let files: string[];
  if (key === "scripts") {
    if (!Array.isArray(declared) || declared.length === 0 || !declared.every((f) => typeof f === "string"))
      return [...errors, "background.scripts must be a non-empty array of strings"];
    files = declared as string[];
    for (const k of Object.keys(background))
      if (k !== "scripts" && k !== other) errors.push(`background key "${k}" is not allowed for the firefox profile`);
  } else {
    if (declared !== undefined && typeof declared !== "string")
      return [...errors, "background.service_worker must be a string"];
    files = typeof declared === "string" ? [declared] : [];
  }
  const what = key === "scripts" ? "background script" : "service worker";
  const sources: { rel: string; src: string }[] = [];
  for (const rel of files) {
    try {
      const src = readBundle(rel);
      sources.push({ rel, src });
      errors.push(...bundleResidue(src).map((p) => `${rel}: ${p}`));
      errors.push(...typescriptResidue(src).map((p) => `${rel}: ${p}`));
      if (/\beval\s*\(|new Function\s*\(/.test(src)) errors.push(`${rel} must not use eval/new Function`);
    } catch (e) {
      errors.push(`${rel}: cannot read declared ${what} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  if (sources.length === files.length) errors.push(...backgroundWorkerErrors(sources, profile));
  return errors;
}

/**
 * Worker constructions in the background bundles (CIB-152, ADR-0008 section 14). A profile without an analyzer Worker (chromium) allows
 * none: no `Worker` or `SharedWorker` reference at all. A Worker-host profile (firefox) requires exactly one construction, across all
 * background files, of the literal shape `new Worker("/<analyzerWorker>")` (one argument, any quote, no options), and no other
 * reference. LIMIT: a lint on minified text, not a security control; an obfuscated reference (globalThis["Wor"+"ker"]) is not seen.
 */
export function backgroundWorkerErrors(
  sources: readonly { rel: string; src: string }[],
  profile: TargetProfileId = "chromium",
): string[] {
  const target = TARGET_PROFILES[profile].analyzerWorker;
  const errors: string[] = [];
  let sites = 0;
  for (const { rel, src } of sources) {
    let rest = src;
    if (target !== null) {
      const site = new RegExp(`\\bnew\\s+Worker\\s*\\(\\s*(["'\`])/${target.replace(/\./g, "\\.")}\\1\\s*\\)`, "g");
      sites += [...src.matchAll(site)].length;
      rest = src.replace(site, "");
    }
    if (/\b(?:Shared)?Worker\b/.test(rest))
      errors.push(
        target === null
          ? `${rel}: a ${profile} background must not reference Worker or SharedWorker`
          : `${rel}: references Worker or SharedWorker other than new Worker("/${target}")`,
      );
  }
  if (target !== null && sites !== 1)
    errors.push(`the ${profile} background must construct new Worker("/${target}") exactly once, found ${sites}`);
  return errors;
}

export function lintManifest(
  manifest: unknown,
  readBundle: (rel: string) => string,
  profile: TargetProfileId = "chromium",
  cloudOrigin: string | null = null,
): string[] {
  if (!isObj(manifest)) return ["manifest is not an object"];
  const target = TARGET_PROFILES[profile];
  const errors: string[] = [...contentScriptShapeErrors(manifest)];
  if (manifest["manifest_version"] !== 3) errors.push("manifest_version must be 3");
  if (!sameJson(manifest["permissions"], target.permissions))
    errors.push(
      `permissions must be exactly ${JSON.stringify(target.permissions)}, got ${JSON.stringify(manifest["permissions"])}`,
    );
  if (!sameJson(manifest["host_permissions"], ALLOWED_HOST_PERMISSIONS))
    errors.push(
      `host_permissions must be exactly ${JSON.stringify(ALLOWED_HOST_PERMISSIONS)}, got ${JSON.stringify(manifest["host_permissions"])}`,
    );
  if (manifest["optional_permissions"] !== undefined) errors.push("optional_permissions not allowed (any value)");
  // Cloud is off unless the deployment supplied one origin: then exactly its `<origin>/*` pattern is allowed here, nothing else.
  if (cloudOrigin === null) {
    if (manifest["optional_host_permissions"] !== undefined) errors.push("optional_host_permissions not allowed yet");
  } else if (!sameJson(manifest["optional_host_permissions"], [cloudOptionalHostPattern(cloudOrigin)]))
    errors.push(
      `optional_host_permissions must be exactly ${JSON.stringify([cloudOptionalHostPattern(cloudOrigin)])}, got ${JSON.stringify(manifest["optional_host_permissions"])}`,
    );
  for (const key of Object.keys(manifest))
    if (
      !ALLOWED_TOP_LEVEL_KEYS.includes(key) &&
      !(target.browserSpecificSettings && key === "browser_specific_settings")
    )
      errors.push(`manifest key "${key}" is not on the allowlist`);
  if (target.browserSpecificSettings) errors.push(...browserSpecificSettingsErrors(manifest));
  // Exact JSON equality: one key (`extension_pages`), the exact string. No normalisation, so whitespace, ordering and case variants, an
  // added `sandbox` key and a string-form policy all fail. This is a static check of the manifest text; the browser enforces the policy.
  const expectedCsp = expectedContentSecurityPolicyFor(cloudOrigin);
  if (!sameJson(manifest["content_security_policy"], expectedCsp))
    errors.push(
      `content_security_policy must be exactly ${JSON.stringify(expectedCsp)}, got ${JSON.stringify(manifest["content_security_policy"])}`,
    );
  errors.push(...warErrors(manifest, profile));
  errors.push(...optionsUiErrors(manifest));
  if (manifest["externally_connectable"] !== undefined) errors.push("externally_connectable not allowed");
  const cs: unknown[] = Array.isArray(manifest["content_scripts"]) ? (manifest["content_scripts"] as unknown[]) : [];
  const first = cs[0];
  if (cs.length !== 1 || !isObj(first) || !sameJson(first["matches"], ALLOWED_MATCHES))
    errors.push(
      `content_scripts must be one entry matching exactly ${ALLOWED_MATCHES.join(", ")}, got ${JSON.stringify(cs.map((c) => (isObj(c) ? c["matches"] : null)))}`,
    );
  if (isObj(first)) {
    for (const key of Object.keys(first))
      if (!ALLOWED_CONTENT_SCRIPT_KEYS.includes(key)) errors.push(`content_scripts[0].${key} is not allowed`);
    if (first["run_at"] !== undefined && first["run_at"] !== "document_idle")
      errors.push(`content_scripts[0].run_at must be document_idle, got ${JSON.stringify(first["run_at"])}`);
  }
  for (const rel of contentScriptFiles(manifest, ["js"])) {
    let src: string;
    try {
      src = readBundle(rel);
    } catch (e) {
      errors.push(`${rel}: cannot read declared content script (${e instanceof Error ? e.message : String(e)})`);
      continue;
    }
    // WXT's runtime contains exactly one guarded window.postMessage (script-started broadcast). Acceptable ONLY when the content
    // script sets noScriptStartedPostMessage (static check; a real-browser listener test is tracked under CIB-27).
    const posts = src.split("postMessage").length - 1;
    const gated = /noScriptStartedPostMessage\s*\|\|\s*window\.postMessage/.test(src);
    const optedOut = /noScriptStartedPostMessage\s*:\s*(!0|true)/.test(src);
    if (posts > 0 && !(posts === 1 && gated && optedOut))
      errors.push(
        `${rel}: postMessage must be opted out via noScriptStartedPostMessage and appear once, gated (T11); found ${posts}, gated=${gated}, optedOut=${optedOut}`,
      );
    errors.push(...bundleResidue(src).map((p) => `${rel}: ${p}`));
    errors.push(...typescriptResidue(src).map((p) => `${rel}: ${p}`));
    errors.push(...contentImportProblems(src).map((p) => `${rel}: ${p}`));
    if (/\beval\s*\(|new Function\s*\(/.test(src)) errors.push(`${rel} must not use eval/new Function`);
    if (/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/.test(src))
      errors.push(`${rel} must not make network requests (dormant bootstrap)`);
  }
  errors.push(...backgroundErrors(manifest, readBundle, profile));
  return errors;
}

/**
 * URLs a lazy chunk may mention. Empty on purpose: the chunk is public by construction (ADR-0009 T-L1) and has no transport, so it
 * names no endpoint. Adding one needs a deliberate change here and in the ADR.
 */
export const CHUNK_URL_ALLOWLIST: readonly string[] = [];

/** Credential-shaped content: the same families the CI tracked-file scan rejects, plus auth headers and cookies. */
const CREDENTIAL_LIKE =
  /ghp_[A-Za-z0-9]{20,}|gh[ousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|\bBearer\s+[A-Za-z0-9._~+/-]{8,}|\bAuthorization\b|\bset-cookie\b|\bx-api-key\b/i;

/** Extension files and analyzer assets the public chunk must not name or carry (offscreen document, worker, shards, TypeScript libs). */
const CHUNK_PRIVATE_REFERENCES =
  /offscreen\.html|offscreen\/|background\.js|chrome-extension:|moz-extension:|\.wxt\b|entrypoints\/|src\/indexer|\blib\.[\w.]*d\.ts\b|\banalyzerHost\b|\bindexSnapshot\b|\bshardStore\b|\bdefShard\b|\bsnapshotLoader\b/;

/**
 * Every `scheme://...` string in `src`, found with `indexOf("://")` and a bounded walk back over the scheme: linear, unlike a regex
 * starting at every letter (`[a-z][a-z0-9+.-]*:\/\/` is quadratic on a long run of letters).
 */
export function urlsIn(src: string): string[] {
  const urls: string[] = [];
  let from = 0;
  for (;;) {
    const at = src.indexOf("://", from);
    if (at < 0) return urls;
    from = at + 3;
    let start = at;
    while (start > 0 && at - start < 40 && /[A-Za-z0-9+.-]/.test(src.charAt(start - 1))) start--;
    while (start < at && !/[A-Za-z]/.test(src.charAt(start))) start++; // a scheme begins with a letter
    if (start === at) continue;
    let end = from;
    while (end < src.length && !/[\s"'`)\\]/.test(src.charAt(end))) end++;
    urls.push(src.slice(start, end));
    from = Math.max(from, end);
  }
}

/** window/self/globalThis-prefixed (dot or bracket) access to network, eval, window-opening, navigation and messaging APIs. */
const GLOBAL_PREFIXED_ESCAPE =
  /\b(?:window|self|globalThis|top|parent)\s*(?:\.\s*|\[\s*["'`])(?:fetch|eval|Function|XMLHttpRequest|WebSocket|EventSource|sendBeacon|postMessage|open|location|Image|chrome|browser)\b/;

/** How many of each of the three approved call shapes a chunk may contain (an upper bound, not a requirement). */
export interface ChunkCallAllowance {
  readonly send: number;
  readonly assign: number;
  readonly reload: number;
}
/** Default for `lintChunk`: a chunk that may contain none of the three calls. */
export const NO_CHUNK_CALLS: ChunkCallAllowance = Object.freeze({ send: 0, assign: 0, reload: 0 });
/** The single lazy chunk (`lazy.js`): at most one transport send, one navigation sink and one Refresh reload (ADR-0009 T-L3). */
export const LAZY_CHUNK_CALLS: ChunkCallAllowance = Object.freeze({ send: 1, assign: 1, reload: 1 });

/**
 * Token separator: whitespace, block comments and line comments, so `navigation/**\/.navigate(u)` is read like `navigation.navigate(u)`.
 * Comments are bounded to 100 characters so no input makes a rule quadratic (an unbounded `/*` alternative cost seconds on 200 KB);
 * a longer comment right after `history`, `navigation`, `open`, a dot or a location property is rejected by its own alternative.
 * Not a general tokenizer: the checks stay lint on raw text.
 */
const SEP = String.raw`(?:\s|\/\*(?:[^*]|\*(?!\/)){0,100}\*\/|\/\/[^\n]{0,100}(?:\n|$))*`;

/**
 * The one approved message send: exactly one argument that is a bare identifier. Not preceded by an identifier character or by a dot, with
 * or without whitespace after it (`opener. location.assign(u)` is a receiver, not the page's own `location`), so
 * `window.chrome.runtime.sendMessage(e)` is not an approved shape.
 * The three call regexes carry `g` (used with `match`/`replace`, which reset `lastIndex`): never use them with `.test` or `.exec`.
 */
export const CHUNK_SEND = /(?<![\w$])(?<!\.\s*)chrome\.runtime\.sendMessage\(([A-Za-z_$][\w$]*)\)/g;
/** The one approved navigation sink: `location.assign(<identifier>)`, not preceded by an identifier character or a dot (even spaced). */
export const CHUNK_ASSIGN = /(?<![\w$])(?<!\.\s*)location\.assign\(([A-Za-z_$][\w$]*)\)/g;
/** The one approved Refresh: `location.reload()` with no argument, not preceded by an identifier character or a dot (even spaced). */
export const CHUNK_RELOAD = /(?<![\w$])(?<!\.\s*)location\.reload\(\)/g;
/**
 * Any `location` token that is not a plain read of one of its URL string properties (assignment, compound assignment and `++`/`--` of
 * such a property still count as "other"): aliasing, bracket access, `.replace(`, `.assign(`, `.reload(`, `.hash =`, `.href +=`.
 * No `g`: used with `.test`.
 */
export const CHUNK_LOCATION_OTHER = new RegExp(
  String.raw`(?<![\w$])location\b(?!${SEP}\.${SEP}(?:href|hash|pathname|search|origin|host|hostname|protocol|port)\b(?!${SEP}(?:\+\+|--|(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=(?!=))))`,
);
/**
 * `location` as an assignment target other than the plain forms: destructuring (`[location.href]=x`, `({a:location.href}=o)`), a
 * parenthesized or nested target (`(location.href)=x`, `[[location.href]]=x`, `({a:{b:location.href}}=o)`), a loop target
 * (`for(location.href of x)`, `for await(...)`), a read followed directly by a comment opener, and a `location` inside an opening bracket or
 * brace that is followed (within 500 characters, no `;`, `=`, `(` or `)` in between) by a closer and then `=`: this covers nested patterns after
 * the read (`[location.href,[b[0]]]=x`, `({a:location.href,b:{c}}=o)`) and long bodies on either side of it up to 500 characters. The bracket and brace rules start at the (rare)
 * `location` token and look back at most 300 characters for the opening bracket, so their cost does not depend on how many brackets
 * the input has. A `location` inside an open bracket or brace whose closer is more than 300 characters away is rejected outright
 * (fail closed: a long destructuring body cannot be used to hide a target). Fail-closed false positives by design: a computed key
 * such as `cache[location.href]=1`, and a read inside a bracket or brace group longer than 300 characters. LIMIT: a pattern with
 * more than 300 characters both before and after `location` and does not match the nested rule above (500-character bounds, brackets or
 * `;=()` between the opener and `location`) is not recognized. No `g`.
 */
export const CHUNK_LOCATION_TARGET = new RegExp(
  [
    String.raw`\blocation\b(?:(?<=\[[^\]]{0,300}location)(?:[^\]]{0,300}\]\s*=(?!=)|(?![^\]]{0,300}\]))|(?<=\{[^}]{0,300}location)(?:[^}]{0,300}\}\s*=(?!=)|(?![^}]{0,300}\})))`,
    String.raw`\blocation\b(?<=[\[{][^\[\]{};=()]{0,500}location)[^;=()]{0,500}[\]}]\s*[\]}]*\s*=(?![=>])`,
    String.raw`\bfor${SEP}(?:await${SEP})?\(${SEP}(?:[\w$]+${SEP}\.${SEP})?location`,
    String.raw`\bfor\s*(?:await\s*)?(?:\(\s*)?\/[*\/]`,
    String.raw`\blocation${SEP}\.${SEP}[\w$]+${SEP}(?:[\])}]${SEP})+(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=(?![=>])`,
    String.raw`\blocation${SEP}\.${SEP}[\w$]+\s*\/[*\/]`,
    String.raw`\blocation${SEP}\.${SEP}[\w$]+${SEP}(?:[\])}]${SEP})*[\])}]\s*\/[*\/]`,
  ].join("|"),
);
/**
 * Other ways to start a navigation or a form/link action (including optional-call and comment-separated forms), and bracket access to
 * the members the allowed calls use. No `g`.
 */
export const CHUNK_NAVIGATION_DENY = new RegExp(
  [
    String.raw`\bhistory${SEP}(?:\?\.|[.[])`,
    String.raw`\bnavigation${SEP}(?:\?\.|\.)${SEP}(?:navigate|reload|traverseTo|back|forward)\b`,
    String.raw`\b(?:pushState|replaceState)\b`,
    String.raw`\bopen${SEP}(?:\?\.${SEP})?\(`,
    String.raw`(?:\.|\?\.)${SEP}(?:click|submit|requestSubmit)\b`,
    String.raw`\brequestSubmit\b`,
    String.raw`\[${SEP}["'\x60](?:assign|replace|reload|href|sendMessage|connect|location|click|submit|open|navigate|pushState|replaceState)\b`,
    String.raw`(?:\+\+|--)${SEP}(?:\(${SEP})*(?:[\w$]+${SEP}\.${SEP})?location\b`,
    String.raw`\b(?:history|navigation|open)\s*\/[*\/]`,
    String.raw`(?:\.|\?\.)\s*\/[*\/]`,
  ].join("|"),
);
/** Extension API access: `chrome.`/`browser.` (also `?.` and bracket, even after a dot) and any `.runtime`. No `g`. */
export const CHUNK_EXTENSION_API = new RegExp(String.raw`\b(?:chrome|browser)${SEP}(?:\?\.|[.[])|\.runtime\b`);
/** The `chrome`/`browser` global used at all (aliasing: `const c = chrome`). Applied after the approved send is removed. No `g`. */
export const CHUNK_EXTENSION_GLOBAL = /(?<![\w$.])(?:chrome|browser)\b/;

const countMatches = (src: string, re: RegExp): number => (src.match(re) ?? []).length;

/** Occurrences of the three approved call shapes in `src` (used by the lazy-source containment test). */
export function chunkCallCounts(src: string): ChunkCallAllowance {
  return {
    send: countMatches(src, CHUNK_SEND),
    assign: countMatches(src, CHUNK_ASSIGN),
    reload: countMatches(src, CHUNK_RELOAD),
  };
}

/** `src` with its first `allowed` matches of `re` replaced by `void 0`; later matches stay and are judged by the general rules. */
export function withoutAllowed(src: string, re: RegExp, allowed: number): string {
  let left = allowed;
  return src.replace(re, (m) => (left-- > 0 ? "void 0" : m));
}

/**
 * Lint of the separately built, web-accessible lazy chunk (ADR-0009). Same residue rules as the shipped bundles, plus: no `import()`
 * and no static `import` (it must be self-contained: Octohint's transitive chunk was denied under use_dynamic_url), no network or page
 * messaging beyond the one approved send, no URL beyond `CHUNK_URL_ALLOWLIST`, nothing credential-shaped, and no reference to private
 * extension files or analyzer assets. Lint, not a proof: obfuscated forms are not detected.
 *
 * `allow` is an upper bound on the three approved call shapes (`chrome.runtime.sendMessage(<id>)`, `location.assign(<id>)`,
 * `location.reload()`). More than the allowance is an error. The allowed matches are replaced by `void 0` and every other rule then
 * runs on the remainder, so the listed variations of those shapes (extra argument, literal argument, alias, bracket access, spaced or newline receiver) still fail. Lint on raw text: obfuscated forms (identifier escapes, string-built names) are NOT detected; the runtime guards are the control.
 */
export function lintChunk(input: string, allow: ChunkCallAllowance = NO_CHUNK_CALLS): string[] {
  for (const k of ["send", "assign", "reload"] as const)
    if (!Number.isInteger(allow[k]) || allow[k] < 0)
      return [`lazy chunk allowance ${k} must be a non-negative integer (got ${String(allow[k])})`];
  const counts = chunkCallCounts(input);
  const errors: string[] = [];
  if (counts.send > allow.send)
    errors.push(
      `lazy chunk has ${counts.send} chrome.runtime.sendMessage(<identifier>) calls; at most ${allow.send} allowed`,
    );
  if (counts.assign > allow.assign)
    errors.push(`lazy chunk has ${counts.assign} location.assign(<identifier>) calls; at most ${allow.assign} allowed`);
  if (counts.reload > allow.reload)
    errors.push(`lazy chunk has ${counts.reload} location.reload() calls; at most ${allow.reload} allowed`);
  // Every denylist check runs on the raw text (no comment stripping, see import-scan.ts), after the allowed calls are removed.
  const src = withoutAllowed(
    withoutAllowed(withoutAllowed(input, CHUNK_SEND, allow.send), CHUNK_ASSIGN, allow.assign),
    CHUNK_RELOAD,
    allow.reload,
  );
  const raw = src;
  errors.push(...bundleResidue(raw), ...typescriptResidue(raw));
  if (/\beval\b|\bFunction\s*\(/.test(src)) errors.push("lazy chunk must not use eval/Function");
  if (
    /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|postMessage|\bimportScripts\b|\bnew\s+Image\b/.test(
      src,
    )
  )
    errors.push("lazy chunk must not make network requests or post messages (no transport yet)");
  if (GLOBAL_PREFIXED_ESCAPE.test(src))
    errors.push("lazy chunk must not reach network, eval, navigation or window APIs through window/self/globalThis");
  if (/\blocation\s*(?:\.\s*(?:href|assign|replace)\b\s*)?=(?!=)|\blocation\s*\.\s*(?:assign|replace)\s*\(/.test(src))
    errors.push("lazy chunk must not navigate (location assignment)");
  if (CHUNK_LOCATION_OTHER.test(src) || CHUNK_LOCATION_TARGET.test(src))
    errors.push(
      "lazy chunk must use location only to read its URL properties (no aliasing, bracket access, replace, hash or href updates)",
    );
  if (CHUNK_NAVIGATION_DENY.test(src))
    errors.push(
      "lazy chunk must not use the history or Navigation API, window.open, click or submit, or bracket access to navigation members",
    );
  if (/\bdocument\s*\.\s*cookie\b/.test(src)) errors.push("lazy chunk must not touch document.cookie");
  if (CHUNK_EXTENSION_API.test(src)) errors.push("lazy chunk must not use extension APIs (chrome./browser./.runtime)");
  if (CHUNK_EXTENSION_GLOBAL.test(src))
    errors.push(
      "lazy chunk must not reference the chrome or browser global outside the one approved send (aliasing, bare use)",
    );
  const imports = scanImports(src);
  if (imports.dynamic.length > 0) errors.push("lazy chunk must not contain import() (self-contained: ADR-0009)");
  if (imports.static.length > 0)
    errors.push("lazy chunk must not contain a static import statement (self-contained: ADR-0009)");
  if (imports.exports.length > 0)
    errors.push("lazy chunk must not contain an export or re-export statement (self-contained: ADR-0009)");
  for (const url of urlsIn(raw))
    if (!CHUNK_URL_ALLOWLIST.includes(url)) errors.push(`lazy chunk must not contain the URL ${url}`);
  if (CREDENTIAL_LIKE.test(raw)) errors.push("lazy chunk must not contain credential-like content");
  const priv = CHUNK_PRIVATE_REFERENCES.exec(raw);
  if (priv !== null)
    errors.push(`lazy chunk must not reference private extension files or analyzer assets: ${priv[0]}`);
  return errors;
}

/**
 * Offscreen document bundle lint (ADR-0002/0006, CIB-32): the analyzer host has no network access. Network API names, worker
 * construction, WebAssembly, remote importScripts/import(), a non-literal import()/importScripts argument and eval/Function are
 * errors. LIMIT: substring/regex lint on minified output, not a security control. Obfuscated access (globalThis["fe"+"tch"],
 * string-concatenated or bracket property names, aliasing through another binding) is NOT detected. The real controls are the
 * absence of any host permission other than codeload for this extension and the network-capture evidence tracked as NOT_VERIFIED
 * in docs/discovery/adr/0002-addendum-offscreen-permissions.md.
 */
export function lintOffscreen(src: string): string[] {
  const errors = [...bundleResidue(src)];
  for (const api of [
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "sendBeacon",
    "SharedWorker",
    "WebAssembly",
  ])
    if (new RegExp(`\\b${api}\\b`).test(src)) errors.push(`offscreen bundle must not reference ${api}`);
  if (/\bnew\s+Worker\b|\bWorker\s*\(/.test(src))
    errors.push("offscreen bundle must not construct a Worker (separate ticket)");
  if (/\bimportScripts\s*\(\s*(?:["'`]\s*(?:https?:)?\/\/|[^"'`\s)])/.test(src))
    errors.push("offscreen bundle must not call importScripts with a remote or non-literal URL");
  if (/\bimport\s*\(\s*["'`]\s*(?:https?:)?\/\//.test(src))
    errors.push("offscreen bundle must not import() a remote URL");
  if (/\bimport\s*\(\s*[^"'`\s)]/.test(src)) errors.push("offscreen bundle must not import() a non-literal specifier");
  if (/\beval\b|\bFunction\s*\(/.test(src)) errors.push("offscreen bundle must not use eval/Function");
  return errors;
}

/** Script sources referenced by the offscreen HTML document (`<script src=...>`), as published paths relative to the document. */
export function offscreenScriptSrcs(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1] ?? "");
}

/** Tags permitted in the offscreen document. Anything else (link, img, iframe, form, meta, base, object, embed, svg, ...) is an error. */
const OFFSCREEN_TAGS = ["html", "head", "meta", "body", "title", "script"];

/** Structural problems of the offscreen HTML: only html/head/body/title and exactly one local module script (no inline, no remote). */
export function offscreenHtmlProblems(html: string): string[] {
  const errors: string[] = [];
  const doc = html.replace(/<!--[\s\S]*?-->/g, "");
  const names = [...doc.matchAll(/<\s*([a-zA-Z][\w:-]*)/g)].map((m) => (m[1] ?? "").toLowerCase());
  for (const n of new Set(names))
    if (!OFFSCREEN_TAGS.includes(n)) errors.push(`offscreen document must not contain <${n}>`);
  if (/<meta\b[^>]*http-equiv/i.test(doc)) errors.push("offscreen document must not use meta http-equiv");
  const scripts = [...doc.matchAll(/<script\b([^>]*)>/gi)];
  if (scripts.length !== 1) errors.push(`offscreen document must contain exactly one script, found ${scripts.length}`);
  for (const m of scripts) {
    const attrs = m[1] ?? "";
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    if (src === undefined) errors.push("offscreen document must not contain an inline script (MV3 CSP)");
    else if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(src) || /^[a-z][a-z0-9+.-]*:/i.test(src))
      errors.push(`offscreen document must not load a remote script: ${src}`);
  }
  return errors;
}

/**
 * Every executable file of the build must be covered by exactly one lint: the offscreen document's scripts (AST lint), the declared
 * service worker, the declared content scripts, or the lazy chunk. A `.js/.mjs/.cjs` nothing declares (a shared chunk the offscreen
 * entry could import, a stray file) is an error, so the offscreen lint can never be skipped by moving code elsewhere. The Python
 * worker adds exactly three covered names (ADR-0010): `pyWorker.js` (its own AST lint profile in check-built) and the two `pyright/`
 * engine files, which are judged by content in check-built (pyBuildProblems: sha256, size and the finding multiset must equal
 * py-engine.lock.json). Covering them here is only sound together with that check, which check-built always runs. Other
 * file types that can carry or load code are rejected unless declared: `.html/.htm/.xhtml` and `.svg` other than `offscreen.html`,
 * any `.wasm`, and any `.json` other than `manifest.json` (rules files, locale or data files with an executable purpose). Plain
 * assets (images, fonts, css) are not covered by this gate.
 */
export function uncoveredScriptFiles(
  manifest: unknown,
  offscreenScripts: readonly string[],
  allFiles: readonly string[],
  optionsScripts: readonly string[] = [],
  profile: TargetProfileId = "chromium",
): string[] {
  const m = isObj(manifest) ? manifest : {};
  const background = m["background"];
  const target = TARGET_PROFILES[profile];
  // A background file is covered only under the key its profile allows: a `scripts` file in a Chromium build stays uncovered.
  const declared = isObj(background) ? background[target.backgroundKey] : undefined;
  // `service_worker` is covered only as a string (the form backgroundErrors lints); an array is covered only under `scripts`.
  const backgroundFiles = (
    target.backgroundKey === "scripts" && Array.isArray(declared) ? declared : [declared]
  ).filter((f): f is string => typeof f === "string");
  const covered = new Set<string>([
    ...offscreenScripts.map((s) => s.replace(/^\//, "")),
    ...backgroundFiles,
    ...contentScriptFiles(manifest, ["js"]),
    LAZY_CHUNK_WAR_RESOURCE,
    PY_WORKER_FILE,
    ...PY_ENGINE_FILES,
    ...optionsScripts.map((s) => s.replace(/^\//, "")),
    ...(target.offscreenDocument ? ["offscreen.html"] : []),
    // The Worker analyzer host bundle (ADR-0008 section 14): covered only under a profile that names it, and only together with
    // check-built, which judges it with the offscreen lint profile under that profile. Under chromium it stays uncovered.
    ...(target.analyzerWorker === null ? [] : [target.analyzerWorker]),
    OPTIONS_PAGE,
    "manifest.json",
  ]);
  return allFiles
    .filter((f) => /\.(?:m?js|cjs|html?|xhtml|svg|wasm|json)$/i.test(f) && !covered.has(f))
    .map(
      (f) => `build file ${f} is not covered by any bundle lint and is not declared (scripts, html, svg, wasm, json)`,
    );
}

/** One entry of the build output as listed WITHOUT following links (see scripts/buildEntries.ts). */
export type BuildEntry = { path: string; kind: "file" | "dir" | "symlink" | "other" };

/** The build output must hold only regular files and directories: a link (file or directory) or a special file is an error. */
export function buildEntryProblems(entries: readonly BuildEntry[]): string[] {
  return entries
    .filter((e) => e.kind === "symlink" || e.kind === "other")
    .map((e) => `the build output must not contain a ${e.kind === "symlink" ? "symlink" : "special file"}: ${e.path}`);
}

/**
 * Lint the built offscreen document: its structure, then each local script it references. `lintBundle` replaces the regex bundle lint
 * (the default, `lintOffscreen`); the build passes the syntax-aware lint from scripts/offscreenAstLint.ts, which cannot be imported here
 * because `typescript` may not be reachable from shipped sources.
 */
export function lintOffscreenDocument(
  html: string,
  readBundle: (rel: string) => string,
  lintBundle: (src: string) => string[] = lintOffscreen,
): string[] {
  const errors = offscreenHtmlProblems(html);
  for (const src of offscreenScriptSrcs(html)) {
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(src)) continue;
    try {
      errors.push(...lintBundle(readBundle(src.replace(/^\//, ""))).map((e) => `${src}: ${e}`));
    } catch (e) {
      errors.push(`${src}: cannot read offscreen script (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return errors;
}
