// A minimal codeload-shaped tarball for the hosted harness (CIB-99): one wrapper directory `<repo>-<sha>` holding the given files, as the
// extension's verified extractor requires (the wrapper must end in the requested 40-hex commit). Plain ustar headers, gzipped with node's
// zlib. Tooling only; it imports nothing from the extension (tool-boundaries), and the extension's own extractor reads it back in the run.
import { gzipSync } from "node:zlib";

const BLOCK = 512;
const octal = (n, width) => Buffer.from(`${n.toString(8).padStart(width - 1, "0")}\0`, "ascii");

function entry(name, body, type) {
  const data = Buffer.from(body, "utf8");
  const h = Buffer.alloc(BLOCK);
  if (Buffer.byteLength(name) > 100) throw new Error(`tar name too long: ${name}`);
  h.write(name, 0, "utf8");
  octal(type === "5" ? 0o755 : 0o644, 8).copy(h, 100);
  octal(0, 8).copy(h, 108);
  octal(0, 8).copy(h, 116);
  octal(data.length, 12).copy(h, 124);
  octal(0, 12).copy(h, 136);
  h.write("        ", 148, "ascii");
  h.write(type, 156, "ascii");
  h.write("ustar\u000000", 257, "latin1");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  const pad = Buffer.alloc(Math.ceil(data.length / BLOCK) * BLOCK);
  data.copy(pad);
  return Buffer.concat([h, pad]);
}

/** @param {string} root the single wrapper directory name (`<repo>-<40 hex>`) @param {Record<string, string>} files path -> text */
export function tarGz(root, files) {
  const parts = [entry(`${root}/`, "", "5")];
  for (const [path, text] of Object.entries(files)) parts.push(entry(`${root}/${path}`, text, "0"));
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts));
}
