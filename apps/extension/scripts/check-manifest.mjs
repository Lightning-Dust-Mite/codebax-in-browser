// Manifest/bundle lint (threat model T6, T11): the built extension must request exactly what ADR-0002 allows.
import fs from "node:fs";
import path from "node:path";

const outDir = path.resolve(import.meta.dirname, "..", ".output", "chrome-mv3");
const m = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
const errors = [];
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
if (m.manifest_version !== 3) errors.push("manifest_version must be 3");
if (!eq(m.permissions ?? [], [])) errors.push(`permissions must be empty, got ${JSON.stringify(m.permissions)}`);
if (m.host_permissions !== undefined && !eq(m.host_permissions, []))
  errors.push(`host_permissions must be absent/empty, got ${JSON.stringify(m.host_permissions)}`);
if (m.optional_host_permissions !== undefined) errors.push("optional_host_permissions not allowed yet");
if (m.web_accessible_resources !== undefined) errors.push("web_accessible_resources not allowed yet");
if (m.externally_connectable !== undefined) errors.push("externally_connectable not allowed");
const cs = m.content_scripts ?? [];
if (cs.length !== 1 || !eq(cs[0].matches, ["https://github.com/*"]))
  errors.push(
    `content_scripts must be one entry matching exactly https://github.com/*, got ${JSON.stringify(cs.map((c) => c.matches))}`,
  );
for (const rel of cs.flatMap((c) => c.js ?? [])) {
  const src = fs.readFileSync(path.join(outDir, rel), "utf8");
  // WXT's runtime contains exactly one guarded window.postMessage (script-started broadcast). It is acceptable ONLY when the
  // content script sets noScriptStartedPostMessage (a static check; a real-browser listener test is tracked under CIB-27).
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
if (errors.length > 0) {
  for (const e of errors) console.error(`manifest lint: ${e}`);
  process.exit(1);
}
console.log("manifest lint: ok");
