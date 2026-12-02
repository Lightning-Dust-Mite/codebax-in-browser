// Manifest/bundle lint (threat model T6, T11): the built extension must request exactly what ADR-0002 allows.
// Pure functions so each rule has a unit test with a negative control. This is lint, not a security control:
// the bundle checks are substring/regex based and can be bypassed by obfuscation.

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const ALLOWED_MATCHES = ["https://github.com/*"];

export function contentScriptFiles(manifest: unknown, kinds: readonly ("js" | "css")[]): string[] {
  if (!isObj(manifest) || !Array.isArray(manifest["content_scripts"])) return [];
  return manifest["content_scripts"].flatMap((cs: unknown) =>
    isObj(cs)
      ? kinds.flatMap((k) =>
          Array.isArray(cs[k]) ? (cs[k] as unknown[]).filter((f): f is string => typeof f === "string") : [],
        )
      : [],
  );
}

export function lintManifest(manifest: unknown, readBundle: (rel: string) => string): string[] {
  if (!isObj(manifest)) return ["manifest is not an object"];
  const errors: string[] = [];
  if (manifest["manifest_version"] !== 3) errors.push("manifest_version must be 3");
  if (!sameJson(manifest["permissions"] ?? [], []))
    errors.push(`permissions must be empty, got ${JSON.stringify(manifest["permissions"])}`);
  if (manifest["host_permissions"] !== undefined && !sameJson(manifest["host_permissions"], []))
    errors.push(`host_permissions must be absent/empty, got ${JSON.stringify(manifest["host_permissions"])}`);
  if (manifest["optional_host_permissions"] !== undefined) errors.push("optional_host_permissions not allowed yet");
  if (manifest["web_accessible_resources"] !== undefined) errors.push("web_accessible_resources not allowed yet");
  if (manifest["externally_connectable"] !== undefined) errors.push("externally_connectable not allowed");
  const cs = Array.isArray(manifest["content_scripts"]) ? manifest["content_scripts"] : [];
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
    if (/\beval\s*\(|new Function\s*\(/.test(src)) errors.push(`${rel} must not use eval/new Function`);
    if (/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/.test(src))
      errors.push(`${rel} must not make network requests (dormant bootstrap)`);
  }
  return errors;
}
