import type tsType from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { locate } from "../../../tests/support/shardQuery";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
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

  it.each([
    ["incomplete input", () => analyze(req({ inputComplete: false }))],
    ["unsupported language", () => analyze(req({ language: "python" }))],
  ])("never touches the store for %s", async (_n, make) => {
    const putSnapshot = vi.fn();
    const r = await cacheVerdict({ putSnapshot }, KEY, make());
    expect(r).toEqual({ ok: false, reason: "not-cacheable" });
    expect(putSnapshot).not.toHaveBeenCalled();
  });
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
    const putSnapshot = vi.fn();
    expect(await cacheVerdict({ putSnapshot }, KEY, v)).toEqual({ ok: false, reason: "not-cacheable" });
    expect(putSnapshot).not.toHaveBeenCalled();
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
    const putSnapshot = vi.fn();
    expect(await cacheVerdict({ putSnapshot }, KEY, v)).toEqual({ ok: false, reason: "not-cacheable" });
    expect(putSnapshot).not.toHaveBeenCalled();
    expect(answerDefinition(v, "gone.ts", 1, 0)).toEqual({ kind: "incomplete" });
  });
});
