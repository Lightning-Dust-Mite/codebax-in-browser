import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { TS_ANALYZER } from "../../analyzer/analysisKey";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../../snapshot";
import { openShardStore } from "../../store/shardStore";
import { analyze, cacheVerdict } from "./analyzerHost";

// A ky-like repository: a tsconfig that extends a package base that is not in the snapshot (`@sindresorhus/tsconfig`, `@tsconfig/node20`).
// Before partial indexes this build was dropped; now it is stored flagged partial (ADR-0007 A5) and never visible as complete.

const libFiles = loadLibFiles();
const SRC = { "src/a.ts": "export function foo() {}\nfoo();\n", "src/b.ts": "import { foo } from './a.js';\nfoo();\n" };
const KEY: SnapshotKey = {
  host: "github.com",
  repoId: 1,
  sha: "a".repeat(40),
  configFingerprint: "f",
  analyzer: { ...TS_ANALYZER },
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
};
const run = (files: Record<string, string>) =>
  analyze({
    language: "typescript",
    files: snapshotOf(files),
    inputComplete: true,
    libFiles,
    inferredLib: ["lib.es5.d.ts"],
  });

let factory: IDBFactory;
beforeEach(() => {
  factory = new IDBFactory();
});

async function publish(files: Record<string, string>) {
  const verdict = run(files);
  const store = await openShardStore({ factory });
  try {
    const put = await cacheVerdict(store, KEY, verdict);
    return {
      verdict,
      put,
      visible: await store.list(),
      all: await store.list({ includePartial: true }),
      served: await store.getShard(KEY, "src/a.ts"),
      servedPartial: await store.getShard(KEY, "src/a.ts", { acceptPartial: true }),
    };
  } finally {
    store.close();
  }
}

const tsconfig = (extendsValue: unknown) => JSON.stringify({ extends: extendsValue, include: ["src"] });

describe("a repository whose tsconfig extends a package base that is not in the snapshot", () => {
  it.each([
    ["a missing scoped package", "@scope/pkg"],
    ["a missing package subpath", "@tsconfig/node20/tsconfig.json"],
    ["an array with one missing package", ["./base.json", "@scope/pkg"]],
  ])("%s ends partial, stored flagged partial, invisible by default", async (_n, ext) => {
    const r = await publish({ ...SRC, "tsconfig.json": tsconfig(ext), "base.json": "{}" });
    expect(r.verdict.status).toBe("partial");
    expect(r.verdict.status === "partial" ? r.verdict.reasons : []).toContain("index-partial");
    expect(r.put.ok).toBe(true);
    expect(r.visible).toEqual([]);
    expect(r.all).toHaveLength(1);
    expect(r.all[0]).toMatchObject({ completeness: "partial" });
    expect(r.served).toEqual({ ok: false, reason: "missing" });
    expect(r.servedPartial).toMatchObject({ ok: true, partial: true });
  });

  it("a workspace-package extends inside the snapshot stays partial for now (workspace resolution is a later slice)", async () => {
    const r = await publish({
      ...SRC,
      "tsconfig.json": tsconfig("@ws/tsconfig"),
      "packages/tsconfig/package.json": JSON.stringify({ name: "@ws/tsconfig", main: "base.json" }),
      "packages/tsconfig/base.json": "{}",
    });
    expect(r.verdict.status).toBe("partial");
    expect(r.all[0]).toMatchObject({ completeness: "partial" });
    expect(r.visible).toEqual([]);
  });
});

describe("complete-index isolation", () => {
  it("an extends of a relative file in the snapshot stays complete, visible and unflagged", async () => {
    const r = await publish({ ...SRC, "tsconfig.json": tsconfig("./base.json"), "base.json": "{}" });
    expect(r.verdict.status).toBe("complete");
    expect(r.visible).toHaveLength(1);
    expect(r.visible[0]).toMatchObject({ completeness: "complete" });
    expect(r.served.ok).toBe(true);
  });

  it("a repository with no extends stays complete", async () => {
    const r = await publish({ ...SRC, "tsconfig.json": JSON.stringify({ include: ["src"] }) });
    expect(r.verdict.status).toBe("complete");
    expect(r.visible[0]).toMatchObject({ completeness: "complete" });
  });
});

describe("upgrade", () => {
  it("a later complete index of the same key replaces the stored partial entry", async () => {
    const partial = await publish({ ...SRC, "tsconfig.json": tsconfig("@scope/pkg") });
    expect(partial.visible).toEqual([]);
    const store = await openShardStore({ factory });
    try {
      const done = run({ ...SRC, "tsconfig.json": JSON.stringify({ include: ["src"] }) });
      expect(done.status).toBe("complete");
      expect((await cacheVerdict(store, KEY, done)).ok).toBe(true);
      expect((await store.list()).map((e) => e.completeness)).toEqual(["complete"]);
      expect((await store.getShard(KEY, "src/a.ts")).ok).toBe(true);
    } finally {
      store.close();
    }
  });
});
