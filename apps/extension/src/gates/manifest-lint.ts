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
