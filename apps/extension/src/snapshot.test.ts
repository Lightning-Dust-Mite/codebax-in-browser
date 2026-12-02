import { describe, expect, it } from "vitest";
import { parseGithubUrl } from "./route";
import { checkShard, identifyCommit, isWellFormedKey, keyString, type SnapshotKey } from "./snapshot";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const KEY: SnapshotKey = {
  host: "github.com",
  repoId: 42,
  sha: OLD,
  configFingerprint: "cfg1",
  analyzer: { id: "pyright", version: "1.1.414" },
  schemaVersion: 1,
};
const route = (url: string) => {
  const r = parseGithubUrl(url);
  if (r === null) throw new Error(`unparsable ${url}`);
  return r;
};

describe("identifyCommit", () => {
  it("accepts a URL-claimed sha only when the repository says it is that commit", () => {
    const r = route(`https://github.com/o/r/blob/${OLD}/src/a.py`);
    expect(identifyCommit(r, { kind: "commit", sha: OLD })).toEqual({ ok: true, sha: OLD, path: "src/a.py" });
  });

  it("refuses a sha-named branch (a branch can be NAMED like a commit)", () => {
    const r = route(`https://github.com/o/r/blob/${OLD}/a.py`);
    expect(identifyCommit(r, { kind: "branch", name: OLD, sha: NEW })).toEqual({ ok: false, reason: "ambiguous-ref" });
  });

  it("refuses when the resolved commit differs from the one in the URL", () => {
    const r = route(`https://github.com/o/r/blob/${OLD}/a.py`);
    expect(identifyCommit(r, { kind: "commit", sha: NEW })).toEqual({ ok: false, reason: "ref-mismatch" });
  });

  it("binds a branch URL to the sha the service worker resolved, splitting a slashed branch name", () => {
    const r = route("https://github.com/o/r/blob/feature/x/src/a.py");
    expect(identifyCommit(r, { kind: "branch", name: "feature/x", sha: NEW })).toEqual({
      ok: true,
      sha: NEW,
      path: "src/a.py",
      branch: "feature/x",
    });
  });

  it("refuses a branch resolution whose name is not a prefix of the URL ref, or leaves no file", () => {
    const r = route("https://github.com/o/r/blob/feature/x/src/a.py");
    expect(identifyCommit(r, { kind: "branch", name: "other", sha: NEW })).toEqual({
      ok: false,
      reason: "ref-mismatch",
    });
    expect(identifyCommit(r, { kind: "branch", name: "feature/x/src/a.py", sha: NEW })).toEqual({
      ok: false,
      reason: "ref-mismatch",
    });
    expect(identifyCommit(r, { kind: "branch", name: "feature", sha: NEW })).toMatchObject({ path: "x/src/a.py" });
  });

  it("refuses unresolved refs, a branch URL given a commit resolution, and malformed resolved shas", () => {
    const r = route("https://github.com/o/r/blob/main/a.py");
    expect(identifyCommit(r, { kind: "missing" })).toEqual({ ok: false, reason: "missing" });
    expect(identifyCommit(r, { kind: "commit", sha: OLD })).toEqual({ ok: false, reason: "unverified" });
    expect(identifyCommit(r, { kind: "branch", name: "main", sha: "ABC" })).toEqual({
      ok: false,
      reason: "unverified",
    });
  });
});

describe("checkShard", () => {
  it("answers only on exact key equality", () => {
    expect(checkShard(KEY, { ...KEY })).toEqual({ ok: true });
  });

  it("refuses the same offsets stored for a different commit (wrong-commit navigation)", () => {
    expect(checkShard({ ...KEY, sha: NEW }, KEY)).toEqual({ ok: false, action: "refuse", mismatched: ["sha"] });
  });

  it("refuses after the branch advanced past the indexed commit", () => {
    const advanced = identifyCommit(route("https://github.com/o/r/blob/main/a.py"), {
      kind: "branch",
      name: "main",
      sha: NEW,
    });
    expect(advanced).toMatchObject({ ok: true, sha: NEW });
    expect(checkShard({ ...KEY, sha: NEW }, KEY)).toMatchObject({ ok: false, action: "refuse" });
  });

  it("refuses another repository or host even at the same sha, and a renamed repo keeps its id", () => {
    expect(checkShard({ ...KEY, repoId: 43 }, KEY)).toEqual({ ok: false, action: "refuse", mismatched: ["repoId"] });
    expect(checkShard(KEY, { ...KEY })).toEqual({ ok: true });
  });

  it("asks for a reindex, never an answer, after an analyzer, schema or config change", () => {
    expect(checkShard({ ...KEY, analyzer: { id: "pyright", version: "1.1.415" } }, KEY)).toEqual({
      ok: false,
      action: "reindex",
      mismatched: ["analyzer"],
    });
    expect(checkShard({ ...KEY, schemaVersion: 2 }, KEY)).toMatchObject({
      action: "reindex",
      mismatched: ["schemaVersion"],
    });
    expect(checkShard({ ...KEY, configFingerprint: "cfg2" }, KEY)).toMatchObject({ action: "reindex" });
  });

  it("treats a source mismatch as refuse even when tooling also changed, and reports every field", () => {
    const v = checkShard({ ...KEY, sha: NEW, schemaVersion: 2 }, KEY);
    expect(v).toEqual({ ok: false, action: "refuse", mismatched: ["sha", "schemaVersion"] });
  });
});

describe("wrong-commit contracts the ticket names", () => {
  it("a page that shows another sha in its DOM cannot change the bound commit: only route + resolution are inputs", () => {
    // The route is parsed from the URL; the resolution comes from the service worker. Binding a URL that names OLD to a
    // resolution that says the commit is NEW is refused, so a mismatch between what the page claims and what the repository
    // says never produces an identity.
    const r = route(`https://github.com/o/r/blob/${OLD}/a.py`);
    expect(identifyCommit(r, { kind: "commit", sha: NEW })).toEqual({ ok: false, reason: "ref-mismatch" });
  });

  it("refuses a sha that differs only in the tail or in letter case", () => {
    const tail = `${"a".repeat(39)}c`;
    expect(checkShard({ ...KEY, sha: tail }, KEY)).toMatchObject({ ok: false, action: "refuse", mismatched: ["sha"] });
    expect(checkShard({ ...KEY, sha: OLD.toUpperCase() }, KEY)).toEqual({
      ok: false,
      action: "refuse",
      mismatched: ["key"],
    });
  });

  it("asks for a reindex when only the analyzer id changes", () => {
    expect(checkShard({ ...KEY, analyzer: { id: "ty", version: "1.1.414" } }, KEY)).toEqual({
      ok: false,
      action: "reindex",
      mismatched: ["analyzer"],
    });
  });

  it("does not let a branch named like a longer ref prefix-match (main vs main-2, main vs mainline/x)", () => {
    const r = route("https://github.com/o/r/blob/main-2/src/a.py");
    expect(identifyCommit(r, { kind: "branch", name: "main", sha: NEW })).toEqual({
      ok: false,
      reason: "ref-mismatch",
    });
    const s = route("https://github.com/o/r/blob/mainline/x/a.py");
    expect(identifyCommit(s, { kind: "branch", name: "main", sha: NEW })).toEqual({
      ok: false,
      reason: "ref-mismatch",
    });
  });

  it("fails closed on malformed keys: NaN or non-positive repo ids, short sha, empty fields, foreign host", () => {
    for (const bad of [
      { ...KEY, repoId: Number.NaN },
      { ...KEY, repoId: 0 },
      { ...KEY, repoId: 1.5 },
      { ...KEY, sha: "abc" },
      { ...KEY, configFingerprint: "" },
      { ...KEY, analyzer: { id: "", version: "1" } },
      { ...KEY, analyzer: { id: "pyright", version: "" } },
      { ...KEY, schemaVersion: -1 },
      { ...KEY, host: "gitlab.com" as "github.com" },
    ]) {
      expect(isWellFormedKey(bad)).toBe(false);
      expect(checkShard(bad, bad)).toMatchObject({ ok: false, action: "refuse" });
    }
    expect(isWellFormedKey(KEY)).toBe(true);
  });

  it("reports a malformed STORED key as a key problem, not as a field mismatch", () => {
    expect(checkShard(KEY, { ...KEY, repoId: Number.NaN })).toEqual({
      ok: false,
      action: "refuse",
      mismatched: ["key"],
    });
  });
});

describe("keyString", () => {
  it("is deterministic and distinguishes every field", () => {
    expect(keyString(KEY)).toBe(keyString({ ...KEY }));
    for (const other of [
      { ...KEY, repoId: 43 },
      { ...KEY, sha: NEW },
      { ...KEY, configFingerprint: "cfg2" },
      { ...KEY, analyzer: { id: "pyright", version: "1.1.415" } },
      { ...KEY, schemaVersion: 2 },
    ])
      expect(keyString(other)).not.toBe(keyString(KEY));
  });

  it("cannot be forged by moving a separator between components", () => {
    const a = keyString({ ...KEY, configFingerprint: "x|3:y", analyzer: { id: "z", version: "1" } });
    const b = keyString({ ...KEY, configFingerprint: "x", analyzer: { id: "y|1:z", version: "1" } });
    expect(a).not.toBe(b);
  });

  it("refuses to serialize a malformed key", () => {
    expect(() => keyString({ ...KEY, repoId: Number.NaN })).toThrow(RangeError);
    expect(() => keyString({ ...KEY, sha: "abc" })).toThrow(RangeError);
  });

  it("is injective where only the length prefix tells components apart", () => {
    // Without the length prefix both would serialize to the same text: "…|ab|c|…" vs "…|a|bc|…" differ here, but a value
    // carrying the delimiter makes the unprefixed forms equal. Prefixes keep them different.
    const a = keyString({ ...KEY, configFingerprint: "a|b", analyzer: { id: "c", version: "1" } });
    const b = keyString({ ...KEY, configFingerprint: "a", analyzer: { id: "b|c", version: "1" } });
    expect(a).not.toBe(b);
    expect(a).toContain("3:a|b");
  });
});
