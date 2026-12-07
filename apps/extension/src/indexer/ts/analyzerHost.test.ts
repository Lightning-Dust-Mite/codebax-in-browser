import type tsType from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { locate } from "../../../tests/support/shardQuery";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { PY_ANALYZER, TS_ANALYZER } from "../../analyzer/analysisKey";
import { usagesState } from "../../analyzer/refCoverage";
import { decodeRefShard, usagesOf } from "../../refShard";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../../snapshot";
import { type AnalyzeRequest, analyze, answerDefinition, cacheVerdict } from "./analyzerHost";

const hooks = vi.hoisted(() => ({ createProgram: false }));
// The compiler's exports are not configurable, so a bound being hit is injected through a wrapper around createProgram.
vi.mock("typescript", async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof tsType }>();
  const real = actual.default;
  const wrapped = {
    ...real,
    createProgram: (...a: Parameters<typeof real.createProgram>) => {
      if (hooks.createProgram) throw new RangeError("boom");
      return real.createProgram(...a);
    },
  };
  return { ...actual, default: wrapped };
});

const libFiles = loadLibFiles();
const SRC = { "a.ts": "export function foo() {}\nfoo();\n", "b.ts": "const x = 1;\n" };
const KEY: SnapshotKey = {
  host: "github.com",
  repoId: 1,
  sha: "a".repeat(40),
  configFingerprint: "f",
  analyzer: { id: "ts", version: "1" },
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
};

const TS_KEY: SnapshotKey = { ...KEY, analyzer: { ...TS_ANALYZER } };

function req(over: Partial<AnalyzeRequest> = {}): AnalyzeRequest {
  return {
    language: "typescript",
    files: snapshotOf(SRC),
    inputComplete: true,
    libFiles,
    inferredLib: ["lib.es5.d.ts"],
    ...over,
  };
}
const fooCol = locate(SRC["a.ts"], 2, "foo");

describe("analyze", () => {
  it("returns unavailable for a language without an engine", () => {
    expect(analyze(req({ language: "python" }))).toEqual({ status: "unavailable", reason: "unsupported-language" });
  });

  it("is complete and cacheable for a complete input", () => {
    const v = analyze(req());
    expect(v.status).toBe("complete");
    if (v.status === "complete") expect(v.cacheable).toBe(true);
  });

  it("is partial and not cacheable when the loader reported incomplete input", () => {
    const v = analyze(req({ inputComplete: false }));
    expect(v.status).toBe("partial");
    if (v.status === "partial") expect(v.reasons).toEqual(["input-incomplete"]);
  });

  it("is unavailable with analyzer-error when the indexer itself throws", () => {
    const hostile = new Proxy(new Map<string, Uint8Array>(), {
      get() {
        throw new RangeError("hostile files");
      },
    });
    expect(analyze(req({ files: hostile }))).toEqual({ status: "unavailable", reason: "analyzer-error" });
  });

  it("reports cancellation", () => {
    expect(analyze(req({ cancel: { isCancellationRequested: () => true } })).status).toBe("cancelled");
  });
});

describe("cacheVerdict", () => {
  it("stores a complete verdict under the key", async () => {
    const putSnapshot = vi.fn(async () => ({ ok: true as const, deduped: false, evicted: 0 }));
    const r = await cacheVerdict({ putSnapshot }, KEY, analyze(req()));
    expect(r.ok).toBe(true);
    expect(putSnapshot).toHaveBeenCalledTimes(1);
  });

  it("publishes a partial verdict flagged partial, never as complete (ADR-0007 A5)", async () => {
    const putSnapshot = vi.fn(async () => ({ ok: true as const, deduped: false, evicted: 0 }));
    const v = analyze(req({ inputComplete: false }));
    expect(v.status).toBe("partial");
    expect((await cacheVerdict({ putSnapshot }, TS_KEY, v)).ok).toBe(true);
    expect(putSnapshot).toHaveBeenCalledTimes(1);
    expect(putSnapshot).toHaveBeenCalledWith(TS_KEY, expect.any(Map), { completeness: "partial" });
  });

  it("Python stays not cacheable when partial: the key's analyzer decides", async () => {
    const putSnapshot = vi.fn();
    const py = { ...KEY, analyzer: { ...PY_ANALYZER } };
    expect(await cacheVerdict({ putSnapshot }, py, analyze(req({ inputComplete: false })))).toEqual({
      ok: false,
      reason: "not-cacheable",
    });
    expect(putSnapshot).not.toHaveBeenCalled();
  });

  it.each([["unsupported language", () => analyze(req({ language: "python" }))]])(
    "never touches the store for %s",
    async (_n, make) => {
      const putSnapshot = vi.fn();
      const r = await cacheVerdict({ putSnapshot }, KEY, make());
      expect(r).toEqual({ ok: false, reason: "not-cacheable" });
      expect(putSnapshot).not.toHaveBeenCalled();
    },
  );
});

describe("answerDefinition", () => {
  it("answers a definition on a complete snapshot", () => {
    expect(answerDefinition(analyze(req()), "a.ts", 2, fooCol)).toMatchObject({
      kind: "definition",
      path: "a.ts",
      line: 1,
    });
  });

  it("answers not-found on a complete snapshot with no occurrence", () => {
    expect(answerDefinition(analyze(req()), "a.ts", 1, 0)).toEqual({ kind: "not-found" });
    expect(answerDefinition(analyze(req()), "missing.ts", 1, 0)).toEqual({ kind: "not-found" });
  });

  it("never says not-found on an incomplete snapshot, but still returns a positive hit", () => {
    const v = analyze(req({ inputComplete: false }));
    expect(answerDefinition(v, "a.ts", 1, 0)).toEqual({ kind: "incomplete" });
    expect(answerDefinition(v, "a.ts", 2, fooCol)).toMatchObject({ kind: "definition" });
  });

  it("is incomplete, not not-found, for a missing shard on a partial verdict that skipped nothing", () => {
    const v = analyze(req({ inputComplete: false }));
    expect(v.status).toBe("partial");
    if (v.status === "partial") expect(v.coverage.files.skipped).toBe(0);
    expect(answerDefinition(v, "gone.ts", 1, 0)).toEqual({ kind: "incomplete" });
  });

  it("is incomplete for a shard that does not decode", () => {
    const v = analyze(req());
    if (v.status === "complete") v.shards.set("a.ts", new Uint8Array([1, 2, 3]));
    expect(answerDefinition(v, "a.ts", 2, fooCol)).toEqual({ kind: "incomplete" });
  });

  it("is unavailable for an unsupported language", () => {
    expect(answerDefinition(analyze(req({ language: "python" })), "a.py", 1, 0)).toEqual({
      kind: "unavailable",
      reason: "unsupported-language",
    });
  });
});

describe("when the indexer hits a bound", () => {
  afterEach(() => {
    hooks.createProgram = false;
  });

  it("is partial with index-partial, not cacheable, and a miss is incomplete", async () => {
    hooks.createProgram = true;
    const v = analyze(req());
    expect(v.status).toBe("partial");
    if (v.status !== "partial") return;
    expect(v.cacheable).toBe(false);
    expect(v.reasons).toContain("index-partial");
    expect(answerDefinition(v, "a.ts", 1, 0)).toEqual({ kind: "incomplete" });
    const putSnapshot = vi.fn(async () => ({ ok: true as const, deduped: false, evicted: 0 }));
    expect((await cacheVerdict({ putSnapshot }, TS_KEY, v)).ok).toBe(true);
    expect(putSnapshot).toHaveBeenCalledWith(TS_KEY, v.shards, { completeness: "partial" });
  });
});

describe("a complete indexer outcome that skipped files", () => {
  it("is partial with files-skipped, not cacheable, and a missing-shard miss is incomplete", async () => {
    // A file the indexer cannot read as UTF-8 is skipped while the run itself finishes.
    const files = snapshotOf(SRC);
    files.set("bad.ts", new Uint8Array([0xff, 0xfe, 0xfd]));
    const v = analyze(req({ files }));
    expect(v.status).toBe("partial");
    if (v.status !== "partial") return;
    expect(v.reasons).toContain("files-skipped");
    expect(v.cacheable).toBe(false);
    const putSnapshot = vi.fn(async () => ({ ok: true as const, deduped: false, evicted: 0 }));
    expect((await cacheVerdict({ putSnapshot }, TS_KEY, v)).ok).toBe(true);
    expect(putSnapshot).toHaveBeenCalledWith(TS_KEY, v.shards, { completeness: "partial" });
    expect(answerDefinition(v, "gone.ts", 1, 0)).toEqual({ kind: "incomplete" });
  });
});

describe("refs of a complete verdict (ADR-0012 section 12)", () => {
  const declCol = locate(SRC["a.ts"], 1, "foo");
  const refsOfA = (v: ReturnType<typeof analyze>) => {
    if (v.status !== "complete" || v.refs === undefined) throw new Error("no refs");
    const bytes = v.refs.get("a.ts");
    if (bytes === undefined) throw new Error("no CBXR for a.ts");
    const d = decodeRefShard(bytes, "a.ts");
    if (!d.ok) throw new Error("CBXR does not decode");
    return d.shard;
  };

  it("derives a CBXR whose symbol at the declaration lists the usage, and a coverage record", () => {
    const v = analyze(req());
    const shard = refsOfA(v);
    const hit = usagesOf(shard, 1, declCol);
    expect(hit?.rows.length).toBe(4);
    expect([shard.paths[hit?.rows[0] as number], hit?.rows[1], hit?.rows[2]]).toEqual(["a.ts", 2, fooCol]);
    if (v.status !== "complete") throw new Error("not complete");
    expect(v.refCoverage).toMatchObject({ shardsPartial: 0, symbolsPartial: 0, abstained: 0, multi: 0 });
    expect(v.refCoverage?.omitted).toBeUndefined();
    expect(usagesState(v.refCoverage, { shard: true, symbol: { rowCount: 1, partial: false } })).toBe("usages");
  });

  it("never lists a symbol with no usages as having rows, and proves it only when nothing abstained", () => {
    const v = analyze(req({ files: snapshotOf({ "a.ts": "export function foo() {}\n" }) }));
    const hit = usagesOf(refsOfA(v), 1, declCol);
    expect(hit?.rows.length).toBe(0);
    if (v.status !== "complete") throw new Error("not complete");
    expect(usagesState(v.refCoverage, { shard: true, symbol: { rowCount: 0, partial: false } })).toBe("none");
  });

  it("counts an unresolved reference as abstained, so a symbol with no rows is unknown, never none", () => {
    const v = analyze(
      req({ files: snapshotOf({ "a.ts": 'import { nope } from "./missing";\nexport const x = 1;\nnope();\n' }) }),
    );
    if (v.status !== "complete") throw new Error("not complete");
    expect(v.refCoverage?.abstained).toBeGreaterThan(0);
    expect(usagesState(v.refCoverage, { shard: true, symbol: { rowCount: 0, partial: false } })).toBe("unknown");
  });

  it("derives no refs for a partial verdict", () => {
    const v = analyze(req({ inputComplete: false }));
    expect(v.status).toBe("partial");
    expect(v).not.toHaveProperty("refs");
    expect(v).not.toHaveProperty("refCoverage");
  });
});

// CIB-87: a real repository whose tsconfig extends a package (ky: "@sindresorhus/tsconfig") skips no file, yet is never published.
describe("a tsconfig that extends a package (CIB-87)", () => {
  const files = {
    "tsconfig.json": JSON.stringify({ extends: "@sindresorhus/tsconfig", include: ["source"] }),
    "package.json": '{"name":"ky","type":"module"}',
    "source/index.ts": 'import {KyError} from "./errors/KyError.js";\nexport const x = new KyError("a");\n',
    "source/errors/KyError.ts": "export class KyError extends Error {}\n",
  };

  it("is partial with index-partial only, skipped 0, and its config says why", () => {
    const v = analyze(req({ files: snapshotOf(files) }));
    if (v.status !== "partial") throw new Error(`expected partial, got ${v.status}`);
    expect(v.reasons).toEqual(["index-partial"]);
    expect(v.coverage.files.skipped).toBe(0);
    expect(v.coverage.files.indexed).toBeGreaterThan(0);
    expect(v.coverage.configs.map((c) => c.partialReasons)).toEqual([["extends-not-relative:@sindresorhus/tsconfig"]]);
  });

  it("never reaches the store, so the snapshot stays unindexed (0 manifests, 0 shards)", async () => {
    const v = analyze(req({ files: snapshotOf(files) }));
    const putSnapshot = vi.fn();
    expect(await cacheVerdict({ putSnapshot }, KEY, v)).toEqual({ ok: false, reason: "not-cacheable" });
    expect(putSnapshot).not.toHaveBeenCalled();
  });
});
