import { bundleResidue, typescriptResidue } from "./boundaries.ts";

// Manifest/bundle lint (threat model T6, T11): the built extension must request exactly what ADR-0002 allows.
// Pure functions so each rule has a unit test with a negative control. This is lint, not a security control:
// the bundle checks are substring/regex based and can be bypassed by obfuscation.

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const ALLOWED_MATCHES = ["https://github.com/*"];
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
  if (manifest["optional_host_permissions"] !== undefined) errors.push("optional_host_permissions not allowed yet");
  if (manifest["web_accessible_resources"] !== undefined) errors.push("web_accessible_resources not allowed yet");
  if (manifest["externally_connectable"] !== undefined) errors.push("externally_connectable not allowed");
  const cs: unknown[] = Array.isArray(manifest["content_scripts"]) ? (manifest["content_scripts"] as unknown[]) : [];
  const first = cs[0];
  if (cs.length !== 1 || !isObj(first) || !sameJson(first["matches"], ALLOWED_MATCHES))
    errors.push(
      `content_scripts must be one entry matching exactly ${ALLOWED_MATCHES.join(", ")}, got ${JSON.stringify(cs.map((c) => (isObj(c) ? c["matches"] : null)))}`,
    );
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

/** Lint of the separately built lazy chunk artifact: same residue rules as the shipped bundles, and no network or page messaging yet. */
export function lintChunk(src: string): string[] {
  const errors = [...bundleResidue(src), ...typescriptResidue(src)];
  if (/\beval\s*\(|new Function\s*\(/.test(src)) errors.push("lazy chunk must not use eval/new Function");
  if (/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|postMessage/.test(src))
    errors.push("lazy chunk must not make network requests or post messages (no transport yet)");
  return errors;
}

/**
 * Offscreen document bundle lint (ADR-0002/0006, CIB-32): the analyzer host has no network access. Any network API name, remote
 * importScripts/import(), or a non-literal importScripts argument is an error. Conservative substring/regex lint, not a security
 * control: obfuscated access (globalThis["fe"+"tch"]) is not detected; the real control is the absence of host permissions for the
 * analyzer plus the network-capture evidence tracked as NOT_VERIFIED in docs/discovery/adr/0002-addendum-offscreen-permissions.md.
 */
export function lintOffscreen(src: string): string[] {
  const errors = [...bundleResidue(src)];
  for (const api of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon"])
    if (new RegExp(`\\b${api}\\b`).test(src))
      errors.push(`offscreen bundle must not reference ${api} (no network access)`);
  if (/\bimportScripts\s*\(\s*(?:["'`]\s*(?:https?:)?\/\/|[^"'`\s)])/.test(src))
    errors.push("offscreen bundle must not call importScripts with a remote or non-literal URL");
  if (/\bimport\s*\(\s*["'`]\s*(?:https?:)?\/\//.test(src))
    errors.push("offscreen bundle must not import() a remote URL");
  if (/\beval\s*\(|new Function\s*\(/.test(src)) errors.push("offscreen bundle must not use eval/new Function");
  return errors;
}

/** Script sources referenced by the offscreen HTML document (`<script src=...>`), as published paths relative to the document. */
export function offscreenScriptSrcs(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1] ?? "");
}

/** Lint the built offscreen document: it must exist, load only local scripts, carry no inline script, and each script must pass. */
export function lintOffscreenDocument(html: string, readBundle: (rel: string) => string): string[] {
  const errors: string[] = [];
  const srcs = offscreenScriptSrcs(html);
  if (srcs.length === 0) errors.push("offscreen document references no script");
  if (/<script\b(?![^>]*\bsrc\s*=)[^>]*>/i.test(html))
    errors.push("offscreen document must not contain an inline script (MV3 CSP)");
  for (const src of srcs) {
    if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(src)) {
      errors.push(`offscreen document must not load a remote script: ${src}`);
      continue;
    }
    try {
      errors.push(...lintOffscreen(readBundle(src.replace(/^\//, ""))).map((e) => `${src}: ${e}`));
    } catch (e) {
      errors.push(`${src}: cannot read offscreen script (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return errors;
}
