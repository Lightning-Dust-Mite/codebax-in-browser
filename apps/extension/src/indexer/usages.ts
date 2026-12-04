// Reference-shard producer (CIB-31 slice 3, ADR-0012): inverts the decoded definition shards (CBXS, defShard.ts) of a whole snapshot
// into one reference shard (CBXR, refShard.ts) per DECLARING file. Language neutral: it reads only what CBXS records, so the TypeScript
// and Python indexers can share it. A pure function: nothing is stored, published or wired to an entry point.
//
// Rules:
//  - a symbol of the declaring file is every distinct answered target position that points into it (the declaration's own occurrence
//    targets itself, so a declaration with no usages is still a symbol with zero rows: "no usages" is then a real answer);
//  - an occurrence whose position equals its own target IS the declaration and is not a row (the decoder rejects it). Any other
//    occurrence of an answered target, including another overload declaration site (CBXS keeps the FIRST declaration as the target),
//    is a row;
//  - external and abstained occurrences have no in-repo declaring file and produce nothing. An abstained occurrence cannot be tied to a
//    symbol, so it can NOT mark any symbol partial: completeness against abstentions is the snapshot coverage's job, not this shard's;
//  - caps (`RefCaps`, defaults = the codec bounds): a shard never exceeds `maxShardBytes` nor `maxPaths` paths. When a cap bites, rows
//    are dropped deterministically, every symbol that lost a row gets SYM_PARTIAL, and the snapshot continues. Path cap: referencing
//    paths past the first `maxPaths - 1` in code-unit order lose all their rows. Size cap: rows are dropped from the tail of the symbol
//    with the most rows (ties: earliest position) until the shard fits;
//  - deterministic: symbols sort by (line, start), rows by (path, line, start) with paths compared by UTF-16 code unit (JS `<`, as the
//    codec requires), the path table is [declaring file, referencing files in that order], and the result map is in path order.

import type { RefCounts } from "../analyzer/refCoverage";
import { type DefShard, FLAG_ABSTAIN } from "../defShard";
import { encodeRefShard, MAX_REF_PATHS, MAX_REF_SHARD_BYTES, SYM_PARTIAL } from "../refShard";

export type RefCaps = { maxShardBytes: number; maxPaths: number };
export const DEFAULT_REF_CAPS: RefCaps = { maxShardBytes: MAX_REF_SHARD_BYTES, maxPaths: MAX_REF_PATHS };

type Row = { path: string; line: number; start: number; end: number };
type Sym = { line: number; start: number; rows: Row[]; partial: boolean };

const HEADER = 22; // refShard.ts layout
const SYM_BYTES = 13;
const ROW_BYTES = 16;
const enc = new TextEncoder();

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byRow = (a: Row, b: Row): number => byCodeUnit(a.path, b.path) || a.line - b.line || a.start - b.start;
const byPos = (a: Sym, b: Sym): number => a.line - b.line || a.start - b.start;

/** Group every answered occurrence of every shard under the symbol it denotes, per declaring file. */
function invert(defs: ReadonlyMap<string, DefShard>): Map<string, Map<string, Sym>> {
  const files = new Map<string, Map<string, Sym>>();
  for (const shard of defs.values()) {
    const own = shard.paths[0] as string;
    for (let i = 0; i < shard.flags.length; i++) {
      if (shard.flags[i] !== 0) continue; // abstained or external
      const target = shard.paths[shard.targets[3 * i] as number] as string;
      const tLine = shard.targets[3 * i + 1] as number;
      const tStart = shard.targets[3 * i + 2] as number;
      let syms = files.get(target);
      if (syms === undefined) {
        syms = new Map();
        files.set(target, syms);
      }
      const key = `${tLine}:${tStart}`;
      let sym = syms.get(key);
      if (sym === undefined) {
        sym = { line: tLine, start: tStart, rows: [], partial: false };
        syms.set(key, sym);
      }
      const line = shard.occ[3 * i] as number;
      const start = shard.occ[3 * i + 1] as number;
      if (target === own && line === tLine && start === tStart) continue; // the declaration itself
      sym.rows.push({ path: own, line, start, end: shard.occ[3 * i + 2] as number });
    }
  }
  return files;
}

/** The referencing paths other than the declaring file that still have a row, in code-unit order. */
function usedPaths(declaring: string, syms: readonly Sym[]): string[] {
  const used = new Set<string>();
  for (const s of syms) for (const r of s.rows) if (r.path !== declaring) used.add(r.path);
  return [...used].sort(byCodeUnit);
}

/** Applies both caps to one declaring file's symbols (sorted, rows sorted); returns the remaining referencing paths, or null when even a rowless shard would not fit. */
function applyCaps(declaring: string, syms: Sym[], caps: RefCaps): string[] | null {
  const others = usedPaths(declaring, syms);
  const keep = new Set(others.slice(0, Math.max(0, caps.maxPaths - 1)));
  if (keep.size < others.length) {
    for (const s of syms) {
      const kept = s.rows.filter((r) => r.path === declaring || keep.has(r.path));
      if (kept.length < s.rows.length) s.partial = true;
      s.rows = kept;
    }
  }
  const rowCount = syms.reduce((n, s) => n + s.rows.length, 0);
  const table = enc.encode([declaring, ...usedPaths(declaring, syms)].join("\n")).length;
  const base = HEADER + table + syms.length * SYM_BYTES;
  if (base > caps.maxShardBytes) return null;
  // The drop order is computed once (most rows first, ties by earliest position), so equal-sized symbols are trimmed from the
  // earliest positions rather than evenly: deterministic, not fair.
  let drop = Math.ceil((base + rowCount * ROW_BYTES - caps.maxShardBytes) / ROW_BYTES);
  for (const s of [...syms].sort((a, b) => b.rows.length - a.rows.length || byPos(a, b))) {
    if (drop <= 0) break;
    const n = Math.min(drop, s.rows.length);
    if (n === 0) continue;
    s.rows = s.rows.slice(0, s.rows.length - n);
    s.partial = true;
    drop -= n;
  }
  return usedPaths(declaring, syms); // the table is measured before the drop, so it can only have shrunk
}

/**
 * One CBXR per declaring file of the snapshot, from its decoded CBXS shards. `partialSymbols` counts symbols (over all files) that
 * lost rows to a cap and carry SYM_PARTIAL, plus every symbol of a shard that is left out. Never throws for a cap; a shard the codec
 * refuses anyway (for example a hostile path in a hand-made input) is left out. `coverage` counts the cases apart (ADR-0012 section
 * 5a): emitted complete, emitted with partial symbols, left out because it cannot fit, left out because the codec refused it; and
 * `abstained`, the snapshot's abstained occurrences (they tie to no symbol, so they mark none partial).
 */
export function buildRefShards(
  defs: ReadonlyMap<string, DefShard>,
  caps: RefCaps,
): { shards: Map<string, Uint8Array>; partialSymbols: number; coverage: RefCounts } {
  const shards = new Map<string, Uint8Array>();
  let partialSymbols = 0;
  const coverage: RefCounts = {
    shardsComplete: 0,
    shardsPartial: 0,
    shardsOmittedCap: 0,
    shardsOmittedCodec: 0,
    symbols: 0,
    symbolsPartial: 0,
    abstained: 0,
  };
  for (const shard of defs.values()) for (const f of shard.flags) if (f & FLAG_ABSTAIN) coverage.abstained++;
  const files = invert(defs);
  for (const declaring of [...files.keys()].sort(byCodeUnit)) {
    const syms = [...(files.get(declaring) as Map<string, Sym>).values()].sort(byPos);
    for (const s of syms) s.rows.sort(byRow);
    const others = applyCaps(declaring, syms, caps);
    if (others !== null) {
      const paths = [declaring, ...others];
      const index = new Map(paths.map((p, i) => [p, i]));
      const rowCount = syms.reduce((n, s) => n + s.rows.length, 0);
      const rows = new Uint32Array(4 * rowCount);
      const symCols = new Uint32Array(3 * syms.length);
      const symFlags = new Uint8Array(syms.length);
      let j = 0;
      for (const [i, s] of syms.entries()) {
        symCols.set([s.line, s.start, s.rows.length], 3 * i);
        symFlags[i] = s.partial ? SYM_PARTIAL : 0;
        for (const r of s.rows) rows.set([index.get(r.path) as number, r.line, r.start, r.end], 4 * j++);
      }
      try {
        shards.set(declaring, encodeRefShard({ paths, syms: symCols, symFlags, rows }));
        const partial = syms.filter((s) => s.partial).length;
        partialSymbols += partial;
        coverage.symbols += syms.length;
        coverage.symbolsPartial += partial;
        if (partial > 0) coverage.shardsPartial++;
        else coverage.shardsComplete++;
        continue;
      } catch {
        coverage.shardsOmittedCodec++; // the codec refused this shard
      }
    } else coverage.shardsOmittedCap++;
    partialSymbols += syms.length;
  }
  return { shards, partialSymbols, coverage };
}
