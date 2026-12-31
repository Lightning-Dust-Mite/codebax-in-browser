/**
 * Parser for the build-time Cloud API origin (founder decision FOUNDER-20261231-R1047-FOLLOWUP-01, Option A; ADR 0014: the deployment
 * supplies a plain https origin). Pure and import-free so wxt.config.ts and the manifest lint can share it.
 *
 * Unset or empty means Cloud is off. Anything else must already be a normalized origin: `https://` plus a lower-case dotted DNS name,
 * nothing more. Nothing is normalized silently; a variant is refused so the value that lands in the manifest is the value the operator wrote.
 */

export type CloudApiOriginResult = { ok: true; origin: string | null } | { ok: false; reason: string };

const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const HTTPS = "https://";

const refuse = (reason: string): CloudApiOriginResult => ({ ok: false, reason });

export function parseCloudApiOrigin(raw: string | undefined): CloudApiOriginResult {
  if (raw === undefined || raw === "") return { ok: true, origin: null };
  if (/[^\x21-\x7e]/.test(raw)) return refuse("contains whitespace, a control character or a non-ASCII character");
  if (raw.includes("*")) return refuse("contains a wildcard");
  if (!raw.startsWith(HTTPS)) return refuse("scheme must be https://");
  const host = raw.slice(HTTPS.length);
  if (host === "") return refuse("host is missing");
  if (host.includes("@")) return refuse("userinfo is not allowed");
  if (host.includes("/")) return refuse("path (including a trailing slash) is not allowed");
  if (host.includes("?")) return refuse("query is not allowed");
  if (host.includes("#")) return refuse("fragment is not allowed");
  if (host.includes(":")) return refuse("explicit port or IPv6 literal is not allowed");
  if (host !== host.toLowerCase()) return refuse("host must be lower-case");
  if (host.length > 253) return refuse("host is longer than 253 characters");
  const labels = host.split(".");
  if (labels.length < 2) return refuse("host must be a dotted DNS name (at least one dot)");
  if (labels.some((l) => l.length === 0 || l.length > 63 || !LABEL.test(l)))
    return refuse("host labels must be 1-63 letters, digits or inner hyphens");
  // An all-numeric final label is how IPv4 literals (dotted, decimal, hex-ish such as 0x7f.1) read; a real TLD is never numeric.
  const tld = labels[labels.length - 1] as string;
  if (/^[0-9]+$/.test(tld) || /^0x/.test(tld)) return refuse("host must not be an IP literal");
  if (labels.some((l) => l.startsWith("xn--"))) return refuse("punycode labels are not allowed");
  // Names that resolve to this machine or a private network are not a public API origin: a browser treats *.localhost as loopback.
  if (["localhost", "local", "localdomain", "internal", "lan", "home", "corp", "invalid"].includes(tld))
    return refuse("host must not use a reserved or local-only top-level label");
  return { ok: true, origin: raw };
}

/** The single CSP connect-src token for a parsed origin. */
export function cloudConnectSrc(origin: string): string {
  return origin;
}

/** The single optional host permission match pattern for a parsed origin. */
export function cloudOptionalHostPattern(origin: string): string {
  return `${origin}/*`;
}

/** The environment variable carrying the deployment's Cloud API origin at build time. Read by wxt.config.ts and by check-built. */
export const CLOUD_API_ORIGIN_ENV = "CBX_CLOUD_API_ORIGIN";

/** The parsed origin from the build environment, or null (Cloud off). Throws on an invalid value so the build fails; the origin is not a secret. */
export function cloudApiOriginFromEnv(env: Readonly<Record<string, string | undefined>>): string | null {
  const parsed = parseCloudApiOrigin(env[CLOUD_API_ORIGIN_ENV]);
  if (!parsed.ok) throw new Error(`${CLOUD_API_ORIGIN_ENV} is invalid: ${parsed.reason}`);
  return parsed.origin;
}
