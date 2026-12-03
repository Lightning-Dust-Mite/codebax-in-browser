// Strict canonical base64 (RFC 4648, standard alphabet, padded) for the runtime transport (CIB-28). chrome.runtime messages are
// JSON-serialised, so a Uint8Array does not survive them; file bytes travel as base64 text in bounded chunks. Linear time, no
// intermediate string per byte, no allocation before the length is checked. Decoding accepts exactly the one canonical encoding of
// a byte string: no whitespace, no URL-safe alphabet, padding exactly where RFC 4648 puts it, and zero trailing bits.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const REVERSE = new Int8Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) REVERSE[ALPHABET.charCodeAt(i)] = i;

/** Length of the canonical encoding of `n` bytes. */
export const encodedLength = (n: number): number => Math.ceil(n / 3) * 4;

export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  // Slices keep each String.fromCharCode call small; the final join is linear.
  const SLICE = 3 * 4096;
  for (let start = 0; start < bytes.length; start += SLICE) {
    const end = Math.min(bytes.length, start + SLICE);
    const codes: number[] = [];
    for (let i = start; i < end; i += 3) {
      const b0 = bytes[i] as number;
      const b1 = i + 1 < bytes.length ? (bytes[i + 1] as number) : 0;
      const b2 = i + 2 < bytes.length ? (bytes[i + 2] as number) : 0;
      const n = (b0 << 16) | (b1 << 8) | b2;
      codes.push(
        ALPHABET.charCodeAt((n >> 18) & 63),
        ALPHABET.charCodeAt((n >> 12) & 63),
        i + 1 < bytes.length ? ALPHABET.charCodeAt((n >> 6) & 63) : 61,
        i + 2 < bytes.length ? ALPHABET.charCodeAt(n & 63) : 61,
      );
    }
    parts.push(String.fromCharCode(...codes));
  }
  return parts.join("");
}

/**
 * Decode `text` into exactly `size` bytes, or null. The text length is compared with the canonical length for `size` BEFORE any
 * buffer is allocated, so a hostile string cannot make us allocate more than the caller already accepted.
 */
export function decodeBase64(text: unknown, size: number): Uint8Array | null {
  if (typeof text !== "string" || !Number.isSafeInteger(size) || size < 0) return null;
  if (text.length !== encodedLength(size)) return null;
  const out = new Uint8Array(size);
  const pad = size % 3 === 0 ? 0 : 3 - (size % 3);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const real = i + 4 === text.length ? 4 - pad : 4; // data characters in this quad
    let n = 0;
    for (let k = 0; k < 4; k++) {
      const c = text.charCodeAt(i + k);
      if (k >= real) {
        if (c !== 61) return null; // padding exactly where the canonical form has it
        n <<= 6;
        continue;
      }
      const v = c < 128 ? (REVERSE[c] as number) : -1;
      if (v < 0) return null; // "=" in a data position, whitespace, the URL-safe alphabet, non-ASCII
      n = (n << 6) | v;
    }
    // The bits below the last whole byte must be zero, or two different texts would decode to the same bytes.
    if ((real === 2 && (n & 0xffff) !== 0) || (real === 3 && (n & 0xff) !== 0)) return null;
    out[o++] = (n >> 16) & 255;
    if (real >= 3) out[o++] = (n >> 8) & 255;
    if (real === 4) out[o++] = n & 255;
  }
  return out;
}
