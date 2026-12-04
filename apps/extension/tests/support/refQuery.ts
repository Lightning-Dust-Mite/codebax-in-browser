// Test-only helpers for the "current-file group" invariant (ADR-0012 section 5): the usages of every symbol inside ONE file, derived
// either from that file's own CBXS (what the content script holds) or from the CBXR rows of every declaring file.
import { type DefShard, FLAG_ABSTAIN, FLAG_EXTERNAL } from "../../src/defShard";
import { decodeRefShard } from "../../src/refShard";

export type Group = [symbol: string, rows: string[]][];

function normalise(groups: Map<string, string[]>): Group {
  return [...groups].map(([k, v]): [string, string[]] => [k, [...v].sort()]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** Symbol `declFile:line:start` -> rows `line:start:end` in the shard's own file, from the CBXS alone; declarations excluded. */
export function groupFromDefs(shard: DefShard): Group {
  const out = new Map<string, string[]>();
  const own = shard.paths[0] as string;
  for (let i = 0; i < shard.flags.length; i++) {
    if ((shard.flags[i] as number) & (FLAG_ABSTAIN | FLAG_EXTERNAL)) continue;
    const target = shard.paths[shard.targets[3 * i] as number] as string;
    const tLine = shard.targets[3 * i + 1] as number;
    const tStart = shard.targets[3 * i + 2] as number;
    const line = shard.occ[3 * i] as number;
    const start = shard.occ[3 * i + 1] as number;
    if (target === own && line === tLine && start === tStart) continue;
    const key = `${target}:${tLine}:${tStart}`;
    out.set(key, [...(out.get(key) ?? []), `${line}:${start}:${shard.occ[3 * i + 2]}`]);
  }
  return normalise(out);
}

/** The same grouping, from the CBXR shards of every declaring file, keeping only the rows whose path is `file`. */
export function groupFromRefs(refs: ReadonlyMap<string, Uint8Array>, file: string): Group {
  const out = new Map<string, string[]>();
  for (const [declaring, bytes] of refs) {
    const d = decodeRefShard(bytes, declaring);
    if (!d.ok) throw new Error(`bad CBXR for ${declaring}: ${d.reason}`);
    const { paths, syms, rows } = d.shard;
    let r = 0;
    for (let i = 0; i < d.shard.symFlags.length; i++) {
      const key = `${declaring}:${syms[3 * i]}:${syms[3 * i + 1]}`;
      for (let k = 0; k < (syms[3 * i + 2] as number); k++, r++) {
        if (paths[rows[4 * r] as number] !== file) continue;
        out.set(key, [...(out.get(key) ?? []), `${rows[4 * r + 1]}:${rows[4 * r + 2]}:${rows[4 * r + 3]}`]);
      }
    }
  }
  return normalise(out);
}
