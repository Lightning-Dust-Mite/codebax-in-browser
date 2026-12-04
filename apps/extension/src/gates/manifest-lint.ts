import { PY_ENGINE_FILES, PY_WORKER_FILE } from "../indexer/py/pyWorkerFiles.ts";
import { bundleResidue, typescriptResidue } from "./boundaries.ts";
import { EXPECTED_CONTENT_SECURITY_POLICY } from "./extensionPagesCsp.ts";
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
export function warErrors(manifest: Json): string[] {
  const war = manifest["web_accessible_resources"];
  if (war === undefined)
    return ["web_accessible_resources is required: exactly the allowlisted lazy chunk entry (ADR-0009)"];
  if (!Array.isArray(war) || war.length !== 1)
    return ["web_accessible_resources must be exactly one allowlisted entry (ADR-0009)"];
  const entry: unknown = war[0];
  if (!isObj(entry)) return ["web_accessible_resources entry must be an object (ADR-0009)"];
  const errors: string[] = [];
  for (const key of Object.keys(entry))
    if (!ALLOWED_WAR_ENTRY_KEYS.includes(key))
      errors.push(`web_accessible_resources entry key "${key}" is not allowed`);
  if (!sameJson(entry["resources"], [LAZY_CHUNK_WAR_RESOURCE]))
    errors.push(`web_accessible_resources resources must be exactly ${JSON.stringify([LAZY_CHUNK_WAR_RESOURCE])}`);
  if (!sameJson(entry["matches"], ALLOWED_MATCHES))
    errors.push(`web_accessible_resources matches must be exactly ${JSON.stringify(ALLOWED_MATCHES)}`);
  if (entry["use_dynamic_url"] !== true) errors.push("web_accessible_resources use_dynamic_url must be true");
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

export function lintManifest(manifest: unknown, readBundle: (rel: string) => string): string[] {
  if (!isObj(manifest)) return ["manifest is not an object"];
  const errors: string[] = [...contentScriptShapeErrors(manifest)];
  if (manifest["manifest_version"] !== 3) errors.push("manifest_version must be 3");
  if (!sameJson(manifest["permissions"], ALLOWED_PERMISSIONS))
    errors.push(
      `permissions must be exactly ${JSON.stringify(ALLOWED_PERMISSIONS)}, got ${JSON.stringify(manifest["permissions"])}`,
    );
  if (!sameJson(manifest["host_permissions"], ALLOWED_HOST_PERMISSIONS))
    errors.push(
      `host_permissions must be exactly ${JSON.stringify(ALLOWED_HOST_PERMISSIONS)}, got ${JSON.stringify(manifest["host_permissions"])}`,
    );
  if (manifest["optional_permissions"] !== undefined) errors.push("optional_permissions not allowed (any value)");
  if (manifest["optional_host_permissions"] !== undefined) errors.push("optional_host_permissions not allowed yet");
  for (const key of Object.keys(manifest))
    if (!ALLOWED_TOP_LEVEL_KEYS.includes(key)) errors.push(`manifest key "${key}" is not on the allowlist`);
  // Exact JSON equality: one key (`extension_pages`), the exact string. No normalisation, so whitespace, ordering and case variants, an
  // added `sandbox` key and a string-form policy all fail. This is a static check of the manifest text; the browser enforces the policy.
  if (!sameJson(manifest["content_security_policy"], EXPECTED_CONTENT_SECURITY_POLICY))
    errors.push(
      `content_security_policy must be exactly ${JSON.stringify(EXPECTED_CONTENT_SECURITY_POLICY)}, got ${JSON.stringify(manifest["content_security_policy"])}`,
    );
  errors.push(...warErrors(manifest));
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
  // The background service worker is always loaded too: it must not carry the analyzer, Node modules or tooling (ADR-0006).
  const background = manifest["background"];
  const worker = isObj(background) ? background["service_worker"] : undefined;
  if (typeof worker === "string") {
    try {
      const src = readBundle(worker);
      errors.push(...bundleResidue(src).map((p) => `${worker}: ${p}`));
      errors.push(...typescriptResidue(src).map((p) => `${worker}: ${p}`));
      if (/\beval\s*\(|new Function\s*\(/.test(src)) errors.push(`${worker} must not use eval/new Function`);
    } catch (e) {
      errors.push(`${worker}: cannot read declared service worker (${e instanceof Error ? e.message : String(e)})`);
    }
  }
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
  /\b(?:window|self|globalThis|top|parent)\s*(?:\.\s*|\[\s*["'`])(?:fetch|eval|Function|XMLHttpRequest|WebSocket|EventSource|sendBeacon|postMessage|open|location|Image)\b/;

/**
 * Lint of the separately built, web-accessible lazy chunk (ADR-0009). Same residue rules as the shipped bundles, plus: no `import()`
 * and no static `import` (it must be self-contained: Octohint's transitive chunk was denied under use_dynamic_url), no network or page
 * messaging (no transport yet), no URL beyond `CHUNK_URL_ALLOWLIST`, nothing credential-shaped, and no reference to private extension
 * files or analyzer assets. Lint, not a proof: obfuscated forms are not detected.
 */
export function lintChunk(src: string): string[] {
  const raw = src; // every denylist check runs on the raw text: no comment stripping (see import-scan.ts)
  const errors = [...bundleResidue(raw), ...typescriptResidue(raw)];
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
  if (/\bdocument\s*\.\s*cookie\b/.test(src)) errors.push("lazy chunk must not touch document.cookie");
  if (/\b(?:chrome|browser)\s*[.[]|\.runtime\b/.test(src))
    errors.push("lazy chunk must not use extension APIs (chrome./browser./.runtime)");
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
): string[] {
  const m = isObj(manifest) ? manifest : {};
  const background = m["background"];
  const worker = isObj(background) ? background["service_worker"] : undefined;
  const covered = new Set<string>([
    ...offscreenScripts.map((s) => s.replace(/^\//, "")),
    ...(typeof worker === "string" ? [worker] : []),
    ...contentScriptFiles(manifest, ["js"]),
    LAZY_CHUNK_WAR_RESOURCE,
    PY_WORKER_FILE,
    ...PY_ENGINE_FILES,
    ...optionsScripts.map((s) => s.replace(/^\//, "")),
    "offscreen.html",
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
