/**
 * The one `content_security_policy.extension_pages` the manifest carries (CIB-29 E2, founder directive 2026-12-04 D2). It is imported by
 * wxt.config.ts (which emits it) and by manifest-lint.ts (which requires EXACT string equality, so a whitespace, ordering or case variant
 * fails), and has no imports so both stay free of anything else.
 *
 * What it is: a browser-enforced allowlist of two GitHub hosts for connect-src. `default-src 'none'` makes every other fetch directive
 * (connect-src, font-src, img-src, style-src, frame-src, ...) block unless listed; `script-src 'self'` and `object-src 'self'` are the
 * only script-side values MV3 accepts. It does NOT widen `host_permissions`, and it adds no `'wasm-unsafe-eval'` or `'unsafe-eval'`.
 * What it is not: zero network. Requests to the two listed hosts are permitted by CSP, so low-bandwidth exfiltration to GitHub, DNS and
 * browser-level traffic, and channels outside CSP (WebRTC) remain. Content scripts are not governed by it (they follow the page).
 */
export const EXTENSION_PAGES_CSP =
  "default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com";

/** The only `content_security_policy` value the manifest may carry: exactly one key, `extension_pages`. A `sandbox` key is rejected. */
export const EXPECTED_CONTENT_SECURITY_POLICY = { extension_pages: EXTENSION_PAGES_CSP } as const;

/**
 * The extension_pages CSP for a deployment: the base string, plus (only when a Cloud API origin is supplied) that one origin appended to
 * connect-src, which is the last directive. Nothing else changes. `null` returns the base string unchanged.
 */
export function extensionPagesCspFor(cloudOrigin: string | null): string {
  return cloudOrigin === null ? EXTENSION_PAGES_CSP : `${EXTENSION_PAGES_CSP} ${cloudOrigin}`;
}

/** The only `content_security_policy` value the manifest may carry for a deployment. */
export function expectedContentSecurityPolicyFor(cloudOrigin: string | null): { readonly extension_pages: string } {
  return { extension_pages: extensionPagesCspFor(cloudOrigin) };
}
