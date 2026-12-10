import { describe, expect, it } from "vitest";
import type { SnapshotKey } from "../snapshot";
import { checkScipIdentity, type ScipGateOptions, type ScipIndexView } from "./scipIdentity";

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const KEY: SnapshotKey = {
  host: "github.com",
  repoId: 42,
  sha: SHA,
  configFingerprint: "cfg1",
  analyzer: { id: "scip-typescript", version: "0.6.2" },
  schemaVersion: 2,
};
const FILES = [
  { path: "src/a.ts", size: 5 },
  { path: "src/b.ts", size: 7 },
];
const opts = (over: Partial<ScipGateOptions> = {}): ScipGateOptions => ({
  wanted: KEY,
  claimed: { ...KEY },
  files: FILES,
  language: "TypeScript",
  maxDocuments: 10,
  maxTotalBytes: 1000,
  ...over,
});
const index = (over: Partial<ScipIndexView> = {}): ScipIndexView => ({
  metadata: {
    version: 0,
    toolInfo: { name: "scip-typescript", version: "0.6.2" },
    projectRoot: `https://github.com/o/r/tree/${SHA}`,
  },
  documents: [
    { relativePath: "src/a.ts", language: "typescript", text: "12345" },
    { relativePath: "src/b.ts", language: "typescript" },
  ],
  ...over,
});
const doc = (relativePath: string | undefined, language = "typescript", text?: string) => ({
  relativePath,
  language,
  text,
});
const reasonOf = (i: ScipIndexView, o: ScipGateOptions = opts()) => {
  const v = checkScipIdentity(i, o);
  return v.ok ? "ok" : v.reason;
};

describe("checkScipIdentity accepts", () => {
  it("an index that matches the snapshot", () => {
    expect(checkScipIdentity(index(), opts())).toEqual({ ok: true, documents: 2, bytes: 12 });
  });
});

describe("checkScipIdentity rejects (fail closed)", () => {
  it.each([
    ["repo id", { repoId: 43 }, ["repoId"]],
    ["commit", { sha: OTHER }, ["sha"]],
    ["config fingerprint", { configFingerprint: "cfg2" }, ["configFingerprint"]],
    ["analyzer version", { analyzer: { id: "scip-typescript", version: "0.6.3" } }, ["analyzer"]],
    ["schema version", { schemaVersion: 1 }, ["schemaVersion"]],
  ])("a claimed %s mismatch", (_n, patch, mismatched) => {
    const v = checkScipIdentity(index(), opts({ claimed: { ...KEY, ...patch } }));
    expect(v).toEqual({ ok: false, reason: "identity-mismatch", mismatched });
  });

  it("a malformed claimed identity (short sha, NaN id)", () => {
    expect(reasonOf(index(), opts({ claimed: { ...KEY, sha: "abc" } }))).toBe("identity-malformed");
    expect(reasonOf(index(), opts({ claimed: { ...KEY, repoId: Number.NaN } }))).toBe("identity-malformed");
    expect(reasonOf(index(), opts({ wanted: { ...KEY, sha: SHA.toUpperCase() } }))).toBe("identity-malformed");
  });

  it("absent or malformed metadata", () => {
    expect(reasonOf({ documents: index().documents })).toBe("metadata-missing");
    expect(reasonOf(index({ metadata: {} }))).toBe("tool-info-missing");
    expect(reasonOf(index({ metadata: { toolInfo: { name: "x" } } }))).toBe("tool-info-missing");
  });

  it("a different tool name or version in the index metadata", () => {
    expect(reasonOf(index({ metadata: { toolInfo: { name: "scip-python", version: "0.6.2" } } }))).toBe(
      "tool-mismatch",
    );
    expect(reasonOf(index({ metadata: { toolInfo: { name: "scip-typescript", version: "9" } } }))).toBe(
      "tool-mismatch",
    );
  });

  it("a project root naming another commit, even beside the right one", () => {
    const root = (projectRoot: string) => index({ metadata: { ...index().metadata, projectRoot } });
    expect(reasonOf(root(`https://github.com/o/r/tree/${OTHER}`))).toBe("project-root-mismatch");
    expect(reasonOf(root(`x/${SHA}/${OTHER}`))).toBe("project-root-mismatch");
    expect(reasonOf(root(`x/${OTHER.toUpperCase()}`))).toBe("project-root-mismatch");
  });

  it("no documents, or more than the budget", () => {
    expect(reasonOf(index({ documents: [] }))).toBe("no-documents");
    expect(reasonOf(index({ documents: undefined }))).toBe("no-documents");
    expect(reasonOf(index(), opts({ maxDocuments: 1 }))).toBe("too-many-documents");
  });

  it.each(["../escape.ts", "/abs.ts", "src/../a.ts", "src\\a.ts", "C:/a.ts", "src//a.ts", "a\u0000.ts", "", undefined])(
    "an unsafe document path %j",
    (p) => {
      const v = checkScipIdentity(index({ documents: [doc(p)] }), opts());
      expect(v).toEqual({ ok: false, reason: "unsafe-path", index: 0 });
    },
  );

  it("a duplicate document", () => {
    expect(checkScipIdentity(index({ documents: [doc("src/a.ts"), doc("src/a.ts")] }), opts())).toEqual({
      ok: false,
      reason: "duplicate-document",
      path: "src/a.ts",
    });
  });

  it("a document absent from the snapshot", () => {
    expect(checkScipIdentity(index({ documents: [doc("src/c.ts")] }), opts())).toEqual({
      ok: false,
      reason: "unknown-document",
      path: "src/c.ts",
    });
  });

  it("a document of another language or without one", () => {
    expect(reasonOf(index({ documents: [doc("src/a.ts", "python")] }))).toBe("language-mismatch");
    expect(reasonOf(index({ documents: [{ relativePath: "src/a.ts" }] }))).toBe("language-mismatch");
  });

  it("embedded text whose byte length differs from the snapshot file (multi-byte counts as bytes)", () => {
    expect(reasonOf(index({ documents: [doc("src/a.ts", "typescript", "1234")] }))).toBe("size-mismatch");
    expect(reasonOf(index({ documents: [doc("src/a.ts", "typescript", "\u00e9\u00e9\u00e9")] }))).toBe("size-mismatch");
    expect(reasonOf(index({ documents: [doc("src/a.ts", "typescript", "abc\u00e9")] }))).toBe("ok");
  });

  it("an index over the byte budget", () => {
    expect(reasonOf(index(), opts({ maxTotalBytes: 11 }))).toBe("over-budget");
    expect(reasonOf(index(), opts({ maxTotalBytes: 12 }))).toBe("ok");
  });

  it("never throws on hostile shapes", () => {
    const hostile = { metadata: null, documents: "x" } as unknown as ScipIndexView;
    expect(reasonOf(hostile)).toBe("metadata-missing");
    const nullDoc = index({ documents: [null as never] });
    expect(reasonOf(nullDoc)).toBe("unsafe-path");
  });
});
