import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Retention guard (CIB-80, docs/engineering/DATA-RETENTION.md sections 5 and 7). The hover shard (CBXH) holds source-derived text, so it
// must not reach persistent storage until the founder decides the open compliance item. Observed by reading source files, so a new
// writer of hover bytes anywhere else fails here and the section 5 audit has to be re-run on purpose.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return e.name.endsWith(".ts") && !/\.(test|fixture)\.ts$|\.d\.ts$/.test(e.name) ? [p] : [];
  });
}

const rel = (p: string): string => path.relative(SRC, p).split(path.sep).join("/");
const mentions = (re: RegExp): string[] =>
  sources(SRC)
    .filter((p) => re.test(fs.readFileSync(p, "utf8")))
    .map(rel)
    .sort();

describe("source text retention guard (CBXH hover shards stay out of persistent storage)", () => {
  it("only the hover codec and the indexer that builds them touch the hover shard codec", () => {
    expect(mentions(/\b(encodeHoverShard|decodeHoverShard|HOVER_MAGIC)\b/)).toEqual([
      "hoverShard.ts",
      "indexer/ts/indexSnapshot.ts",
    ]);
  });

  it("only the indexer names the hover output map; no store, analyzer host or cache code receives it", () => {
    expect(mentions(/\bhoverShards\b/)).toEqual(["indexer/ts/indexSnapshot.ts"]);
  });

  it("no non-test code switches the hover producer on", () => {
    expect(mentions(/\bhover\s*:\s*true\b/)).toEqual([]);
  });

  it("the shard store knows nothing about hover shards", () => {
    expect(fs.readFileSync(path.join(SRC, "store/shardStore.ts"), "utf8")).not.toMatch(/hover|CBXH/i);
  });
});
