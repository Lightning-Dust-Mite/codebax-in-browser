import { bundleResidue, typescriptResidue } from "./boundaries.ts";
import { cloudOptionalHostPattern } from "./cloudApiOrigin.ts";
import { scanImports } from "./import-scan.ts";
import {
  CHUNK_EXTENSION_API,
  CHUNK_EXTENSION_GLOBAL,
  CHUNK_SEND,
  chunkCallCounts,
  contentScriptFiles,
  OPTIONS_PAGE,
  offscreenScriptSrcs,
  optionsUiErrors,
  urlsIn,
  withoutAllowed,
} from "./manifest-lint.ts";

// Built-output gate for the options page (ADR-0011, CIB-33). Pure: the caller supplies the built manifest and readers, so every rule
// runs on fixtures in unit tests and on `.output/chrome-mv3` in scripts/check-built.ts. The page is an extension page in the extension
// origin, never injected into github.com: it must be a static document with exactly one local module script, the script must be
// self-contained (no import, no shared chunk), have no network or messaging API (one counted `chrome.runtime.sendMessage(<identifier>)` to the service worker is the single exception, CIB-227), build markup only through text nodes, and stay small.
// Lint on built output, not a security control: obfuscated forms are not detected.

/** Provisional gzip budget for the options page scripts (store + view, measured on the first CI build; raising it needs an ADR-0011 note). */
export const OPTIONS_BUDGET_GZ_BYTES = 16 * 1024;

/**
 * CIB-227 (ADR-0011 addendum): the ONE approved extension call of the options bundle, the lazy chunk's shape `chrome.runtime.sendMessage(<identifier>)`
 * (manifest-lint.ts `CHUNK_SEND`: spaced receivers, aliases, `window.chrome...`, extra arguments and literals do not match). It carries the job
 * panel's request to the service worker (entrypoints/options/main.ts); the panel module itself never names `chrome`.
 */
export const OPTIONS_SEND_ALLOWANCE = 1;

/**
 * ADR-0011 options gate, on-demand Cloud access (CIB-228): when the build has a configured Cloud API origin, the options bundle may hold at most ONE of
 * each `chrome.permissions.contains(<identifier>)`, `.request(<identifier>)` and `.remove(<identifier>)`. `request` needs the click's user gesture,
 * so it cannot go through the service worker. Same shape rules as CHUNK_SEND (spaced receivers, aliases, `window.chrome...`, literals and extra arguments do not match).
 * The browser is the real control: it grants only origins listed in `optional_host_permissions`, which the manifest lint pins to the one origin pattern.
 * With no origin configured the allowance is zero and the default build is as strict as before.
 */
export const PERMISSION_CALLS: readonly RegExp[] = ["contains", "request", "remove"].map(
  (m) => new RegExp(String.raw`(?<![\w$])(?<!\.\s*)chrome\.permissions\.${m}\(([A-Za-z_$][\w$]*)\)`, "g"),
);

/** Tags the built options document may contain. Anything else (link, img, iframe, form, style, base, object, svg, ...) is an error. */
const OPTIONS_TAGS = ["html", "head", "meta", "title", "body", "div", "main", "script"];

/** Structural problems of the built options HTML: static tags only, no inline script or handler attribute, one local module script. */
export function optionsHtmlProblems(html: string): string[] {
  const errors: string[] = [];
  const doc = html.replace(/<!--[\s\S]*?-->/g, "");
  const names = [...doc.matchAll(/<\s*([a-zA-Z][\w:-]*)/g)].map((m) => (m[1] ?? "").toLowerCase());
  for (const n of new Set(names))
    if (!OPTIONS_TAGS.includes(n)) errors.push(`options document must not contain <${n}>`);
  if (/<meta\b[^>]*http-equiv/i.test(doc)) errors.push("options document must not use meta http-equiv");
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(doc)) errors.push("options document must not carry an inline event handler");
  if (/\sstyle\s*=|\sformaction\s*=|\ssrcdoc\s*=/i.test(doc))
    errors.push("options document must not carry style, formaction or srcdoc attributes");
  const scripts = [...doc.matchAll(/<script\b([^>]*)>/gi)];
  if (scripts.length !== 1) errors.push(`options document must contain exactly one script, found ${scripts.length}`);
  for (const m of scripts) {
    const attrs = m[1] ?? "";
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    if (src === undefined) errors.push("options document must not contain an inline script (MV3 CSP)");
    else if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(src) || /^[a-z][a-z0-9+.-]*:/i.test(src))
      errors.push(`options document must not load a remote script: ${src}`);
    else if (src.split("/").includes(".."))
      errors.push(`options document script must not leave the extension root: ${src}`);
    if (!/\btype\s*=\s*["']module["']/i.test(attrs)) errors.push("options document script must be type=module");
  }
  return errors;
}

/**
 * Lint of one script the options page loads. Same residue rules as the shipped bundles, plus: no import, import() or export (it must be
 * self-contained, so it can never share a chunk with the offscreen document), no network or page messaging, no worker, no extension
 * API beyond the one approved `chrome.runtime.sendMessage(<identifier>)` (`allowSend`; the page opens IndexedDB directly), no eval, no dialog (`confirm`/`alert`/`prompt`), no timer-driven polling,
 * no markup injection (`innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`), no URL and nothing navigating.
 */
export function lintOptionsBundle(
  input: string,
  allowSend: number = OPTIONS_SEND_ALLOWANCE,
  cloudOrigin: string | null = null,
): string[] {
  const errors: string[] = [];
  const sends = chunkCallCounts(input).send;
  if (sends > allowSend)
    errors.push(
      `options bundle has ${sends} chrome.runtime.sendMessage(<identifier>) calls; at most ${allowSend} allowed`,
    );
  // The allowed calls are removed first; every other rule then runs on the remainder, so a second call, a spaced, aliased,
  // `window.chrome` or literal-argument form still fails the extension-API rule below.
  const permissionAllowance = cloudOrigin === null ? 0 : 1;
  const src = PERMISSION_CALLS.reduce(
    (acc, re) => withoutAllowed(acc, re, permissionAllowance),
    withoutAllowed(input, CHUNK_SEND, allowSend),
  );
  errors.push(...bundleResidue(src), ...typescriptResidue(src));
  if (/\beval\b|\bFunction\s*\(/.test(src)) errors.push("options bundle must not use eval/Function");
  if (
    /\bfetch\b|XMLHttpRequest|WebSocket|EventSource|sendBeacon|postMessage|\bimportScripts\b|\bnew\s+Image\b|\bWorker\b|\bSharedWorker\b|\bBroadcastChannel\b/.test(
      src,
    )
  )
    errors.push("options bundle must not use network, messaging or worker APIs");
  // Also catches what the plain `chrome.` test misses: the global used at all (`const c = chrome`), `chrome?.x`, `globalThis["chrome"]`
  // and any `.permissions` property. The allowed calls were removed above, so only a second or differently shaped use remains.
  if (
    /\b(?:chrome|browser)\s*[.[]|\.runtime\b|\bsendMessage\b|\.permissions\b/.test(src) ||
    CHUNK_EXTENSION_API.test(src) ||
    CHUNK_EXTENSION_GLOBAL.test(src)
  )
    errors.push("options bundle must not use extension APIs (chrome./browser./.runtime/sendMessage)");
  if (
    /\.(?:innerHTML|outerHTML)\b|\binsertAdjacentHTML\b|\bdocument\s*\.\s*write(?:ln)?\b|\bDOMParser\b|\bcreateContextualFragment\b/.test(
      src,
    )
  )
    errors.push("options bundle must not inject markup (text nodes only)");
  if (/\b(?:confirm|alert|prompt)\s*\(/.test(src)) errors.push("options bundle must not open a browser dialog");
  if (/\bsetInterval\b|\brequestIdleCallback\b/.test(src)) errors.push("options bundle must not poll on a timer");
  if (/\blocation\s*(?:\.\s*(?:href|assign|replace)\b\s*)?=(?!=)|\blocation\s*\.\s*(?:assign|replace)\s*\(/.test(src))
    errors.push("options bundle must not navigate");
  if (/\bdocument\s*\.\s*cookie\b/.test(src)) errors.push("options bundle must not touch document.cookie");
  const imports = scanImports(src);
  if (imports.dynamic.length > 0) errors.push("options bundle must not contain import() (self-contained: ADR-0011)");
  if (imports.static.length > 0)
    errors.push("options bundle must not contain a static import statement (self-contained: ADR-0011)");
  if (imports.exports.length > 0) errors.push("options bundle must not contain an export statement");
  // The one optional host permission pattern is the only URL the bundle may hold, and only when an origin is configured.
  const allowedUrl = cloudOrigin === null ? null : cloudOptionalHostPattern(cloudOrigin);
  for (const url of urlsIn(src)) if (url !== allowedUrl) errors.push(`options bundle must not contain the URL ${url}`);
  return errors;
}

export interface OptionsBuild {
  /** File content relative to the output dir, or null when missing. */
  readonly read: (rel: string) => string | null;
  /** Gzip size (level 9) of a file relative to the output dir, or null when missing. */
  readonly gzip: (rel: string) => number | null;
}

/**
 * Everything the build must hold for the options page, fail-closed: `options_ui` present and exact, `options.html` present and clean,
 * every script it loads present, lint-clean and within budget, and none of those files declared as a content script. (They are also
 * absent from web_accessible_resources, which lintManifest requires to be exactly the lazy chunk.)
 */
export function optionsBuildProblems(
  manifest: unknown,
  files: OptionsBuild,
  cloudOrigin: string | null = null,
): string[] {
  const m = typeof manifest === "object" && manifest !== null ? (manifest as Record<string, unknown>) : {};
  const errors: string[] = [];
  if (m["options_ui"] === undefined) errors.push("the build must declare options_ui (ADR-0011)");
  errors.push(...optionsUiErrors(m));
  const html = files.read(OPTIONS_PAGE);
  if (html === null) return [...errors, `${OPTIONS_PAGE} is missing from the build`];
  errors.push(...optionsHtmlProblems(html).map((e) => `${OPTIONS_PAGE}: ${e}`));
  const scripts = offscreenScriptSrcs(html).map((s) => s.replace(/^\//, ""));
  const declared = new Set(contentScriptFiles(manifest, ["js", "css"]));
  let gz = 0;
  for (const rel of scripts) {
    if (declared.has(rel) || declared.has(OPTIONS_PAGE))
      errors.push(`${rel}: the options page must not be declared as a content script`);
    const src = files.read(rel);
    if (src === null) {
      errors.push(`${rel}: options script is missing from the build`);
      continue;
    }
    errors.push(...lintOptionsBundle(src, OPTIONS_SEND_ALLOWANCE, cloudOrigin).map((e) => `${rel}: ${e}`));
    gz += files.gzip(rel) ?? 0;
  }
  if (gz > OPTIONS_BUDGET_GZ_BYTES)
    errors.push(`options scripts ${gz} B gzip exceed the ${OPTIONS_BUDGET_GZ_BYTES} B budget`);
  return errors;
}
