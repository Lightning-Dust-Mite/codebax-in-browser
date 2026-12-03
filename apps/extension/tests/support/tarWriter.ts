// Test-only (not shipped: outside src/ and entrypoints/): a minimal tar writer that can also build LYING archives. It writes
// ustar headers, pax and GNU long-name records, any entry type, a header size that differs from the data, raw name bytes, and
// gzips the result with node's zlib. The extractor under test never uses it.
import { gzipSync } from "node:zlib";

const enc = new TextEncoder();
const BLOCK = 512;

export type EntryInit = {
  /** Name as text, or raw bytes (to test NUL and invalid UTF-8). */
  name: string | Uint8Array;
  body?: Uint8Array | string;
  /** Typeflag character: "0" file, "1" hardlink, "2" symlink, "3" char dev, "4" block dev, "5" dir, "6" fifo. */
  type?: string;
  /** Header size field, when it should differ from the body length (lying archive). */
  size?: number;
  linkname?: string;
  prefix?: string;
};

function octal(n: number, width: number): Uint8Array {
  return enc.encode(`${n.toString(8).padStart(width - 1, "0")}\0`);
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const bytesOf = (v: Uint8Array | string): Uint8Array => (typeof v === "string" ? enc.encode(v) : v);

/** Header block with a valid checksum. */
export function header(init: EntryInit, dataLength: number): Uint8Array {
  const h = new Uint8Array(BLOCK);
  h.set(bytesOf(init.name).subarray(0, 100), 0);
  h.set(octal(0o644, 8), 100);
  h.set(octal(0, 8), 108);
  h.set(octal(0, 8), 116);
  h.set(octal(init.size ?? dataLength, 12), 124);
  h.set(octal(0, 12), 136);
  h.set(enc.encode("        "), 148);
  h[156] = (init.type ?? "0").charCodeAt(0);
  if (init.linkname !== undefined) h.set(enc.encode(init.linkname).subarray(0, 100), 157);
  h.set(enc.encode("ustar\u000000"), 257);
  if (init.prefix !== undefined) h.set(enc.encode(init.prefix).subarray(0, 155), 345);
  let sum = 0;
  for (const b of h) sum += b;
  h.set(enc.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
  return h;
}

/** One entry: header plus data padded to a block boundary. The data written is the body, whatever `size` claims. */
export function entry(init: EntryInit): Uint8Array {
  const data = bytesOf(init.body ?? "");
  const padded = new Uint8Array(Math.ceil(data.length / BLOCK) * BLOCK);
  padded.set(data);
  return concat([header(init, data.length), padded]);
}

/** A pax extended header (`x`) for the NEXT entry. Values are raw bytes so a NUL or bad UTF-8 can be smuggled in. */
export function pax(records: Record<string, string | Uint8Array>): Uint8Array {
  const parts = Object.entries(records).map(([k, v]) => {
    const body = concat([enc.encode(` ${k}=`), bytesOf(v), enc.encode("\n")]);
    let len = body.length + 1;
    while (String(len).length + body.length !== len) len = String(len).length + body.length;
    return concat([enc.encode(String(len)), body]);
  });
  return entry({ name: "PaxHeader", body: concat(parts), type: "x" });
}

/** A GNU long-name record (`L`) for the NEXT entry. */
export function gnuLongName(name: string | Uint8Array): Uint8Array {
  return entry({ name: "././@LongLink", body: concat([bytesOf(name), new Uint8Array(1)]), type: "L" });
}

/** Archive bytes: the entries and the two-zero-block end marker (omit with `end: false` to truncate). */
export function tarball(entries: readonly Uint8Array[], end = true): Uint8Array {
  return concat(end ? [...entries, new Uint8Array(BLOCK * 2)] : entries);
}

export const gzip = (bytes: Uint8Array): Uint8Array => new Uint8Array(gzipSync(bytes));

/** A well-formed codeload-shaped tarball: wrapper directory `<root>/` and the given files. */
export function repoTarball(root: string, files: Record<string, string>): Uint8Array {
  return gzip(
    tarball([
      entry({ name: `${root}/`, type: "5" }),
      ...Object.entries(files).map(([path, body]) => entry({ name: `${root}/${path}`, body })),
    ]),
  );
}
