import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coverageOf, refShardOf, verdictWithRefs } from "../../tests/support/refFixtures";
import { cacheClientVerdict } from "../analyzer/analysisCache";
import { usagesState } from "../analyzer/refCoverage";
import { usagesOf } from "../refShard";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { encodeCoverage, REF_COVERAGE_NAME } from "./refBundle";
import { readRefs } from "./refRead";
import { openShardStore, type ShardStore } from "./shardStore";

const keyOf = (n: number, over: Partial<SnapshotKey> = {}): SnapshotKey => ({
  host: "github.com",
  repoId: 100,
  sha: n.toString(16).padStart(40, "0"),
  configFingerprint: "cfg-1",
  analyzer: { id: "codebax-py", version: "1" },
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  ...over,
});

let factory: IDBFactory;
let open: ShardStore[];
async function openStore(): Promise<ShardStore> {
  const s = await openShardStore({ factory, budgetBytes: 100_000 });
  open.push(s);
  return s;
}
const goodRef = (): Uint8Array => refShardOf("a.ts", ["b.ts"]);
const goodCoverage = (): Uint8Array => encodeCoverage(coverageOf());
const withTrailing = (b: Uint8Array): Uint8Array => Uint8Array.of(...b, 0);

beforeEach(() => {
  factory = new IDBFactory();
  open = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of open) s.close();
});

describe("readRefs after a published snapshot", () => {
  it("returns the CBXR of the declaring file and the coverage, and they answer a usages lookup", async () => {
    const store = await openStore();
    await cacheClientVerdict(store, keyOf(1), verdictWithRefs());
    const read = await readRefs(store, keyOf(1), "a.ts");
    expect(read.coverage).toEqual(coverageOf());
    const hit = read.shard === undefined ? null : usagesOf(read.shard, 1, 0);
    expect(hit?.rows.length).toBe(4);
    const lookup = { shard: true as const, symbol: { rowCount: 1, partial: hit?.partial ?? true } };
    expect(usagesState(read.coverage, lookup)).toBe("usages");
  });

  it("a file without a CBXR reads as absent shard with the snapshot's coverage (unknown, not 'no usages')", async () => {
    const store = await openStore();
    await cacheClientVerdict(store, keyOf(1), verdictWithRefs());
    const read = await readRefs(store, keyOf(1), "b.ts");
    expect(read.shard).toBeUndefined();
    expect(usagesState(read.coverage, { shard: false })).toBe("unknown");
  });

  it("a snapshot without refs reads as nothing at all", async () => {
    const store = await openStore();
    await cacheClientVerdict(store, keyOf(1), verdictWithRefs({ refs: undefined, refCoverage: undefined }));
    expect(await readRefs(store, keyOf(1), "a.ts")).toEqual({ shard: undefined, coverage: undefined });
  });
});

describe("exact identity", () => {
  it("never serves refs from another commit, repository, fingerprint, analyzer or schema", async () => {
    // Mutation: a store lookup that ignores a key field (or readRefs substituting a listed key) returns the shard for one of these.
    const store = await openStore();
    await cacheClientVerdict(store, keyOf(1), verdictWithRefs());
    const others = [
      keyOf(2),
      keyOf(1, { repoId: 101 }),
      keyOf(1, { configFingerprint: "cfg-2" }),
      keyOf(1, { analyzer: { id: "codebax-py", version: "2" } }),
      keyOf(1, { schemaVersion: SNAPSHOT_SCHEMA_VERSION + 1 }),
    ];
    for (const other of others)
      expect(await readRefs(store, other, "a.ts")).toEqual({ shard: undefined, coverage: undefined });
  });

  it("two commits keep their own CBXR for the same path", async () => {
    const store = await openStore();
    await cacheClientVerdict(store, keyOf(1), verdictWithRefs());
    const two = verdictWithRefs({
      refs: [{ path: "a.ts", bytes: refShardOf("a.ts", ["b.ts", "c.ts"]) }],
    });
    await cacheClientVerdict(store, keyOf(2), two);
    expect((await readRefs(store, keyOf(1), "a.ts")).shard?.paths).toEqual(["a.ts", "b.ts"]);
    expect((await readRefs(store, keyOf(2), "a.ts")).shard?.paths).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("refuses a version 1 snapshot even when it holds a valid CBXR (written before the schema bump)", async () => {
    // Mutation: dropping the schema guard in readRefs returns the shard.
    const store = await openStore();
    const old = keyOf(1, { schemaVersion: 1 });
    await store.putSnapshot(
      old,
      new Map([
        ["a.ts", Uint8Array.of(1)],
        ["/r/a.ts", goodRef()],
        [REF_COVERAGE_NAME, goodCoverage()],
      ]),
    );
    expect(await readRefs(store, old, "a.ts")).toEqual({ shard: undefined, coverage: undefined });
  });

  it("an unsafe declaring path reads as absent without touching the store", async () => {
    const getShard = vi.fn();
    for (const p of ["", "/etc/passwd", "../a.ts", "a/../b.ts", "a\\b.ts"])
      expect(await readRefs({ getShard }, keyOf(1), p)).toEqual({ shard: undefined, coverage: undefined });
    expect(getShard).not.toHaveBeenCalled();
  });
});

describe("corrupt data at rest fails closed", () => {
  const publish = async (ref: Uint8Array, coverage: Uint8Array): Promise<{ store: ShardStore }> => {
    const store = await openStore();
    const put = await store.putSnapshot(
      keyOf(1),
      new Map([
        ["a.ts", Uint8Array.of(1)],
        ["/r/a.ts", ref],
        [REF_COVERAGE_NAME, coverage],
      ]),
    );
    expect(put.ok).toBe(true);
    return { store };
  };

  it.each<[string, () => Uint8Array]>([
    ["garbage bytes", () => Uint8Array.of(1, 2, 3)],
    ["a trailing byte", () => withTrailing(goodRef())],
    ["a truncated shard", () => goodRef().slice(0, 30)],
    ["a CBXR of another declaring file stored under this name", () => refShardOf("b.ts", ["a.ts"])],
  ])("a corrupt CBXR (%s) reads as no shard, and the coverage is still read", async (_name, make) => {
    // Mutation: returning the bytes without decodeRefShard(…, declaringPath) hands the corrupt or foreign shard to the consumer.
    const { store } = await publish(make(), goodCoverage());
    const read = await readRefs(store, keyOf(1), "a.ts");
    expect(read.shard).toBeUndefined();
    expect(read.coverage).toEqual(coverageOf());
  });

  it.each<[string, Uint8Array]>([
    ["not JSON", new TextEncoder().encode("nope")],
    ["an unknown key", new TextEncoder().encode(JSON.stringify({ ...coverageOf(), line: "x" }))],
    ["an inconsistent record", new TextEncoder().encode(JSON.stringify({ ...coverageOf(), shardsPartial: 1 }))],
  ])("a corrupt coverage record (%s) reads as no coverage, and the shard is still read", async (_name, bytes) => {
    const { store } = await publish(goodRef(), bytes);
    const read = await readRefs(store, keyOf(1), "a.ts");
    expect(read.coverage).toBeUndefined();
    expect(read.shard?.paths).toEqual(["a.ts", "b.ts"]);
    // Rows without coverage can be shown as partial at most (ADR-0012 section 5a, rule 1).
    expect(usagesState(read.coverage, { shard: true, symbol: { rowCount: 1, partial: false } })).toBe("partial");
  });

  it("a store that throws reads as nothing, never as an exception", async () => {
    const getShard = vi.fn().mockRejectedValue(new Error("idb gone"));
    expect(await readRefs({ getShard }, keyOf(1), "a.ts")).toEqual({ shard: undefined, coverage: undefined });
  });

  it("an interrupted put (writing record only) reads as nothing", async () => {
    const store = await openStore();
    const original = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      k?: IDBValidKey,
    ) {
      if ((value as { state?: string }).state === "complete") throw new DOMException("boom", "UnknownError");
      return original.call(this, value, k);
    });
    await cacheClientVerdict(store, keyOf(1), verdictWithRefs());
    vi.restoreAllMocks();
    expect(await readRefs(store, keyOf(1), "a.ts")).toEqual({ shard: undefined, coverage: undefined });
  });
});
