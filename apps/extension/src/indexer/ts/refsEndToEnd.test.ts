// End to end for the TypeScript refs producer (ADR-0012 section 12): a real analysis, through the wire, to what the store would publish.
import { describe, expect, it } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { CHANNEL, PROTOCOL_VERSION, parseOffscreenToSw, type WireVerdict } from "../../analyzer/protocol";
import { buildSnapshotShards, REF_COVERAGE_NAME, refShardName } from "../../store/refBundle";
import { analyze } from "./analyzerHost";
import { toWireVerdict } from "./offscreenHandler";

const libFiles = loadLibFiles();
const SRC = { "a.ts": "export function foo() {}\nfoo();\n", "b.ts": "const x = 1;\n" };

/** The verdict as the service worker receives it: serialised by the handler, then validated by the wire parser. */
function overTheWire(inputComplete: boolean): WireVerdict {
  const v = analyze({
    language: "typescript",
    files: snapshotOf(SRC),
    inputComplete,
    libFiles,
    inferredLib: ["lib.es5.d.ts"],
  });
  if (v.status === "cancelled" || v.status === "unavailable") throw new Error(`unexpected ${v.status}`);
  const parsed = parseOffscreenToSw({
    channel: CHANNEL,
    v: PROTOCOL_VERSION,
    type: "result",
    id: "req-00000001",
    verdict: toWireVerdict(v),
  });
  if (!parsed.ok || parsed.value.type !== "result") throw new Error("the wire parser refused the verdict");
  return parsed.value.verdict;
}

describe("TypeScript refs from analysis to the published shard map", () => {
  it("keeps the refs and the coverage record: the set is consistent, not downgraded to CBXS only", () => {
    const verdict = overTheWire(true);
    if (verdict.status !== "complete") throw new Error("not complete");
    expect(verdict.refs?.map((r) => r.path)).toContain("a.ts");
    const built = buildSnapshotShards(verdict);
    expect(built.refs).toBe("stored");
    expect(built.shards.has(refShardName("a.ts"))).toBe(true);
    expect(built.shards.has(REF_COVERAGE_NAME)).toBe(true);
    expect(built.shards.has("a.ts")).toBe(true);
  });

  it("a partial verdict carries no refs and stores none", () => {
    const verdict = overTheWire(false);
    expect(verdict.status).toBe("partial");
    expect(verdict).not.toHaveProperty("refs");
    expect(verdict).not.toHaveProperty("refCoverage");
    if (verdict.status !== "partial") throw new Error("not partial");
    // Even when a partial verdict is handed to the publisher it stores no reference data (the cache refuses it earlier, this pins the shape).
    const names = [...buildSnapshotShards({ shards: verdict.shards }).shards.keys()];
    expect(names.filter((n) => n.startsWith("/r/") || n.startsWith("/c/"))).toEqual([]);
  });
});
