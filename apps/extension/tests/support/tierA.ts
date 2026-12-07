// Test-only helpers for the Tier A eligibility tests (CIB-94): decode every occurrence of an index run into a comparable cell,
// and read the fields the S2b1 outcome adds without depending on their types (so the red commit still compiles).
import { createHash } from "node:crypto";
import { decodeShard, FLAG_ABSTAIN, FLAG_EXTERNAL } from "../../src/defShard";
import { type IndexOptions, type IndexOutcome, indexSnapshot } from "../../src/indexer/ts/indexSnapshot";
import { loadLibFiles, snapshotOf } from "./tsLibs";

export const libFiles = loadLibFiles();
export const SMALL_LIB = ["lib.es5.d.ts"] as const;

/** One occurrence: `A` abstain, `X` external, otherwise `D:<path>:<line>:<col>` (a served definition). */
export type Cell = string;

/** Key `file|line|start|end` -> cell, over every shard of an outcome. */
export function cellsOf(shards: ReadonlyMap<string, Uint8Array>): Map<string, Cell> {
  const m = new Map<string, Cell>();
  for (const [file, bytes] of shards) {
    const d = decodeShard(bytes, file);
    if (!d.ok) throw new Error(`bad shard ${file}: ${d.reason}`);
    const s = d.shard;
    for (let i = 0; i < s.flags.length; i++) {
      const f = s.flags[i] as number;
      const key = `${file}|${s.occ[3 * i]}|${s.occ[3 * i + 1]}|${s.occ[3 * i + 2]}`;
      if (f & FLAG_ABSTAIN) {
        if ((s.targets[3 * i] as number) + (s.targets[3 * i + 1] as number) + (s.targets[3 * i + 2] as number) !== 0)
          throw new Error(`abstain with a target at ${key}`);
        m.set(key, "A");
      } else if (f & FLAG_EXTERNAL) m.set(key, "X");
      else m.set(key, `D:${s.paths[s.targets[3 * i] as number]}:${s.targets[3 * i + 1]}:${s.targets[3 * i + 2]}`);
    }
  }
  return m;
}

export const isServed = (c: Cell | undefined): c is Cell => c?.startsWith("D:") === true;

export type TierAOutcome = Exclude<IndexOutcome, { status: "cancelled" }>;

/** Index a hand-written snapshot. `inputComplete` is passed through the (S2b1) option of the same name; the cast keeps the red commit compiling. */
export function indexFiles(
  files: Record<string, string>,
  extra: Partial<IndexOptions> & { inputComplete?: boolean } = {},
): TierAOutcome {
  const out = indexSnapshot(snapshotOf(files), {
    libFiles,
    inferredLib: SMALL_LIB,
    ...(extra as Partial<IndexOptions>),
  });
  if (out.status === "cancelled") throw new Error("cancelled");
  return out;
}

/** Like `indexFiles` for a snapshot given as bytes (a file that is not valid UTF-8, for example). */
export function indexBytes(
  files: ReadonlyMap<string, Uint8Array>,
  extra: Partial<IndexOptions> & { inputComplete?: boolean } = {},
): TierAOutcome {
  const out = indexSnapshot(files, { libFiles, inferredLib: SMALL_LIB, ...(extra as Partial<IndexOptions>) });
  if (out.status === "cancelled") throw new Error("cancelled");
  return out;
}

/** The S2b1 field `tierA` of a partial outcome (undefined before it exists, and on a complete outcome). */
export function tierAOf(out: IndexOutcome): boolean | undefined {
  return (out as unknown as { tierA?: boolean }).tierA;
}

export type TierABlock = {
  eligibleFiles: number;
  served: number;
  folded: number;
  foldedByRule: Record<string, number>;
  hops: number;
  variantsMax: number;
};
/** The optional `coverage.tierA` block (present only when the fold ran). */
export function tierABlock(out: IndexOutcome): TierABlock | undefined {
  return (out.coverage as unknown as { tierA?: TierABlock }).tierA;
}

/** The cell at the nth standalone occurrence of `token` on 1-based `line` of `file`. */
export function cellAt(
  out: TierAOutcome,
  files: Record<string, string>,
  file: string,
  line: number,
  token: string,
  nth = 0,
): Cell | undefined {
  const src = (files[file] as string).split("\n")[line - 1];
  if (src === undefined) throw new Error(`no line ${line} in ${file}`);
  const re = new RegExp(`(?<![\\w$])${token.replace(/[.*+?^${}()|[\]\\$]/g, "\\$&")}(?![\\w$])`, "gu");
  const col = [...src.matchAll(re)][nth]?.index;
  if (col === undefined) throw new Error(`no occurrence ${nth} of ${token} on ${file}:${line}`);
  for (const [k, v] of cellsOf(out.shards)) {
    const [f, l, s] = k.split("|");
    if (f === file && Number(l) === line && Number(s) === col) return v;
  }
  return undefined;
}

/** sha256 over every shard (sorted by path) of both families: the byte-identity witness of the complete-build parity tests. */
export function digestOf(out: TierAOutcome): string {
  const h = createHash("sha256");
  for (const [family, map] of [
    ["S", out.shards],
    ["H", out.hoverShards ?? new Map<string, Uint8Array>()],
  ] as const) {
    for (const k of [...map.keys()].sort()) {
      h.update(`${family}:${k}:${map.get(k)?.length}\n`);
      h.update(map.get(k) as Uint8Array);
    }
  }
  return h.digest("hex");
}
