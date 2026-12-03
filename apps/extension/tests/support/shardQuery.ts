// Test-only helpers to ask the shards "what does the token at line N, the nth occurrence of TOKEN, define?".
import { type DefShard, decodeShard, type Hit, lookup } from "../../src/defShard";

/** UTF-16 column of the `nth` standalone occurrence of `token` on 1-based `line` of `text` (word boundaries as the scorer's `resolve`). */
export function locate(text: string, line: number, token: string, nth = 0): number {
  const src = text.split("\n")[line - 1];
  if (src === undefined) throw new Error(`no line ${line}`);
  const re = new RegExp(`(?<![\\w$])${token.replace(/[.*+?^${}()|[\]\\$]/g, "\\$&")}(?![\\w$])`, "gu");
  const hits = [...src.matchAll(re)].map((m) => m.index);
  const col = hits[nth];
  if (col === undefined) throw new Error(`no occurrence ${nth} of ${token} on line ${line}`);
  return col;
}

export function shardOf(shards: ReadonlyMap<string, Uint8Array>, file: string): DefShard {
  const bytes = shards.get(file);
  if (bytes === undefined) throw new Error(`no shard for ${file}`);
  const d = decodeShard(bytes, file);
  if (!d.ok) throw new Error(`bad shard for ${file}: ${d.reason}`);
  return d.shard;
}

export function hitAt(
  shards: ReadonlyMap<string, Uint8Array>,
  sources: Readonly<Record<string, string>>,
  file: string,
  line: number,
  token: string,
  nth = 0,
): Hit | null {
  const text = sources[file];
  if (text === undefined) throw new Error(`no source ${file}`);
  return lookup(shardOf(shards, file), line, locate(text, line, token, nth));
}
