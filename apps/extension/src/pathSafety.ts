// The extractor's path rules, shared by the service worker's parsers and the lazy chunk's usages parser (CIB-27). Pure, dependency-light:
// it imports only the path byte cap, so a chunk that parses a usages reply does not bundle the analyzer protocol.

import { MAX_PATH_BYTES } from "./defShard";

const LIMITS = { maxPath: MAX_PATH_BYTES };
const utf8 = new TextEncoder();
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// Mirrors FORMAT_CHARS and DRIVE_LETTER in snapshot/extract.ts (pinned by a test), plus bidi embedding/isolate controls.
const FORMAT_CHARS = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
const DRIVE_LETTER = /^[A-Za-z]:/;

/** The extractor's path rules: repo-relative, NFC, well-formed, within the byte cap, no traversal, backslash or control chars. */
export function isSafePath(x: unknown): x is string {
  if (typeof x !== "string" || x.length === 0 || x.length > LIMITS.maxPath) return false;
  if (utf8.encode(x).length > LIMITS.maxPath) return false;
  if (x !== x.normalize("NFC") || x !== x.toWellFormed()) return false;
  if (x.startsWith("/") || x.includes("\\") || CONTROL.test(x) || FORMAT_CHARS.test(x) || DRIVE_LETTER.test(x))
    return false;
  return x.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}
