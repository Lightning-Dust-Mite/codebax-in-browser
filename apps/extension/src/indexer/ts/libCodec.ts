// Decode the lib files bundled into the offscreen document (CIB-28). The build packs them into one string, `CBXLIB1:` followed by the
// base64 of the gzip of a JSON object {name: text}, and replaces the placeholder in libBlob.ts with it (scripts/offscreenLibs.ts).
// Nothing is read from the network: the text is part of the extension package, delivered inside the offscreen script. Decoding uses the
// platform DecompressionStream (the same primitive as snapshot/gunzip.ts) and fails closed: anything unexpected is `null`, which the
// offscreen handler answers as `libs-unavailable`, never as an empty result.

import type { LibFiles } from "./host";

export const LIB_BLOB_MAGIC = "CBXLIB1:";
/** Upper bound on the decoded JSON (the shipped set is a few MiB); a blob that inflates past it is refused. */
const MAX_DECODED_BYTES = 32 * 1024 * 1024;

async function gunzipAll(gz: Uint8Array): Promise<Uint8Array | null> {
  const gunzip = new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  const reader = new Blob([gz as BlobPart]).stream().pipeThrough(gunzip).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.length;
    if (total > MAX_DECODED_BYTES) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(next.value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** The lib texts by base name, or null when the blob is absent (placeholder), malformed or too large. Never rejects. */
export async function decodeLibs(blob: string): Promise<LibFiles | null> {
  if (!blob.startsWith(LIB_BLOB_MAGIC)) return null;
  try {
    const binary = atob(blob.slice(LIB_BLOB_MAGIC.length));
    const json = await gunzipAll(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    if (json === null) return null;
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const libs = new Map<string, string>();
    for (const [name, text] of Object.entries(parsed)) {
      if (typeof text !== "string") return null;
      libs.set(name, text);
    }
    return libs.size === 0 ? null : libs;
  } catch {
    return null;
  }
}
