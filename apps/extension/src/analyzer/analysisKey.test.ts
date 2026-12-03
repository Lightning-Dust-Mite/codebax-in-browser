import { describe, expect, it } from "vitest";
import { PY_OVERLAY_ENGINE } from "../indexer/py/workerSide";
import { checkShard, isWellFormedKey, keyString } from "../snapshot";
import { makeSnapshotIdentity, type SnapshotIdentity } from "../snapshot/identity";
import {
  configFingerprint,
  languageOfPath,
  PY_ANALYZER,
  PY_OPTIONS_TAG,
  snapshotKeyFor,
  TS_ANALYZER,
  TS_OPTIONS_TAG,
} from "./analysisKey";
import { PY_ENGINE_SHA256, PYRIGHT_VERSION } from "./pyEngineIdentity";

const enc = new TextEncoder();
const files = (o: Record<string, string>): Map<string, Uint8Array> =>
  new Map(Object.entries(o).map(([k, v]) => [k, enc.encode(v)]));

describe("languageOfPath", () => {
  it.each([
    ["src/a.ts", "typescript"],
    ["src/a.tsx", "typescript"],
    ["src/a.mts", "typescript"],
    ["src/a.cts", "typescript"],
    ["src/a.d.ts", "typescript"],
    ["src/a.js", "javascript"],
    ["src/a.jsx", "javascript"],
    ["src/a.mjs", "javascript"],
    ["src/a.cjs", "javascript"],
  ])("%s is %s", (p, lang) => expect(languageOfPath(p)).toBe(lang));

  it.each(["README.md", "src/a.ts.bak", "src/ts", "src/a.TS"])("%s has no analyzer", (p) =>
    expect(languageOfPath(p)).toBeNull(),
  );
});

describe("configFingerprint", () => {
  it("is a 64-hex SHA-256 and deterministic", async () => {
    const f = files({ "tsconfig.json": "{}" });
    const a = await configFingerprint(f, "typescript");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await configFingerprint(files({ "tsconfig.json": "{}" }), "typescript")).toBe(a);
  });

  it("does not depend on insertion order", async () => {
    const a = await configFingerprint(files({ "tsconfig.json": "{}", "pkg/package.json": "{}" }), "typescript");
    const b = await configFingerprint(files({ "pkg/package.json": "{}", "tsconfig.json": "{}" }), "typescript");
    expect(a).toBe(b);
  });

  it("changes with a config's content or path and ignores source files", async () => {
    const base = await configFingerprint(files({ "tsconfig.json": "{}", "src/a.ts": "1" }), "typescript");
    expect(await configFingerprint(files({ "tsconfig.json": '{"a":1}', "src/a.ts": "1" }), "typescript")).not.toBe(
      base,
    );
    expect(await configFingerprint(files({ "x/tsconfig.json": "{}", "src/a.ts": "1" }), "typescript")).not.toBe(base);
    expect(await configFingerprint(files({ "tsconfig.json": "{}", "src/a.ts": "2" }), "typescript")).toBe(base);
  });

  it("tells apart the same bytes held by different configs", async () => {
    const a = await configFingerprint(files({ "jsconfig.json": "", "tsconfig.json": "ab" }), "typescript");
    const b = await configFingerprint(files({ "jsconfig.json": "ab", "tsconfig.json": "" }), "typescript");
    expect(a).not.toBe(b);
  });

  it("is not the empty string even for a snapshot without configs", async () => {
    expect((await configFingerprint(new Map(), "typescript")).length).toBe(64);
  });
});

describe("snapshotKeyFor", () => {
  it("builds a well-formed key from the verified identity", async () => {
    const identity = makeSnapshotIdentity({ repoId: 9, sha: "c".repeat(40), owner: "o", repo: "r" });
    if (identity === null) throw new Error("fixture identity is invalid");
    const key = snapshotKeyFor(identity, await configFingerprint(new Map(), "typescript"), "typescript");
    expect(isWellFormedKey(key)).toBe(true);
    expect(key).toMatchObject({ host: "github.com", repoId: 9, sha: "c".repeat(40), analyzer: TS_ANALYZER });
  });
});

const ident = (sha: string): SnapshotIdentity => {
  const i = makeSnapshotIdentity({ repoId: 9, sha, owner: "o", repo: "r" });
  if (i === null) throw new Error("fixture identity is invalid");
  return i;
};
const A = "a".repeat(40);
const B = "b".repeat(40);

describe("languageOfPath for Python", () => {
  it.each(["src/a.py", "src/a.pyi", "a.py", "pkg/sub/__init__.pyi"])("%s is python", (p) =>
    expect(languageOfPath(p)).toBe("python"),
  );
  it.each(["src/a.pyc", "src/a.pyx", "src/a.py.bak", "src/py", "src/a.PY", "src/a.pyw"])("%s is not python", (p) =>
    expect(languageOfPath(p)).toBeNull(),
  );
});

describe("TypeScript identity is unchanged (pinned)", () => {
  it("keeps the fingerprints byte-for-byte", async () => {
    expect(await configFingerprint(new Map(), "typescript")).toBe(
      "b30fcdcacf48708f056abc4b188194f66dc131cfc713ed6ae67411847db765d5",
    );
    expect(await configFingerprint(files({ "tsconfig.json": "{}" }), "typescript")).toBe(
      "0821a6d4dafbd00511aec92eb1844fb91fbf5626511260a7094301e2f0bae59e",
    );
    expect(TS_OPTIONS_TAG).toBe("codebax-ts-options-1");
  });

  it("keeps the whole key for typescript and javascript", async () => {
    const fp = await configFingerprint(new Map(), "typescript");
    const expected = {
      host: "github.com",
      repoId: 9,
      sha: A,
      configFingerprint: "b30fcdcacf48708f056abc4b188194f66dc131cfc713ed6ae67411847db765d5",
      analyzer: { id: "codebax-ts", version: "5.9.3" },
      schemaVersion: 1,
    };
    expect(snapshotKeyFor(ident(A), fp, "typescript")).toEqual(expected);
    expect(snapshotKeyFor(ident(A), fp, "javascript")).toEqual(expected);
    expect(await configFingerprint(new Map(), "javascript")).toBe(fp);
  });
});

describe("Python identity", () => {
  it("derives the analyzer version from the engine identity constants", () => {
    expect(PY_ENGINE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(PY_ANALYZER.version).toBe(`${PYRIGHT_VERSION}+${PY_ENGINE_SHA256.slice(0, 12)}`);
    expect(PY_ANALYZER.version).toBe("1.1.415+d5e0bda254e3");
    expect(PY_ANALYZER.version).toMatch(/^1\.1\.415\+[0-9a-f]{12}$/);
  });

  it("names the same engine as the worker stamps into its coverage, minus the hash suffix", () => {
    expect(PY_OVERLAY_ENGINE.id).toBe(PY_ANALYZER.id);
    expect(PY_OVERLAY_ENGINE.version).toBe(PYRIGHT_VERSION);
    expect(PY_ANALYZER.version.startsWith(`${PY_OVERLAY_ENGINE.version}+`)).toBe(true);
  });

  it("fingerprints only the options tag: no file, config or source changes it", async () => {
    const empty = await configFingerprint(new Map(), "python");
    expect(empty).toBe("7bbdd1832f046aa38d3818fb765db4c053744b8acd4d84b91a3dc8bc1535377a");
    expect(PY_OPTIONS_TAG).toBe("codebax-py-options-1");
    const noisy = files({
      "pyproject.toml": "[tool.x]",
      "tsconfig.json": "{}",
      "package.json": "{}",
      "src/a.py": "x = 1",
    });
    expect(await configFingerprint(noisy, "python")).toBe(empty);
  });

  it("never shares a fingerprint with TypeScript, even for the same files", async () => {
    const f = files({ "src/a.py": "x = 1" });
    expect(await configFingerprint(f, "python")).not.toBe(await configFingerprint(f, "typescript"));
  });

  it("builds a well-formed key that differs from the TypeScript key for the same snapshot", async () => {
    const f = files({ "src/a.py": "x = 1" });
    const py = snapshotKeyFor(ident(A), await configFingerprint(f, "python"), "python");
    const ts = snapshotKeyFor(ident(A), await configFingerprint(f, "typescript"), "typescript");
    expect(isWellFormedKey(py)).toBe(true);
    expect(py.analyzer).toEqual(PY_ANALYZER);
    expect(py).toMatchObject({ host: "github.com", repoId: 9, sha: A });
    expect(keyString(py)).not.toBe(keyString(ts));
    // Even with the fingerprint held equal, the analyzer alone separates the two languages.
    const sameFp = snapshotKeyFor(ident(A), ts.configFingerprint, "python");
    expect(keyString(sameFp)).not.toBe(keyString(ts));
  });
});

describe("stored Python shards are checked against the wanted key", () => {
  const pyKey = async (sha: string) =>
    snapshotKeyFor(ident(sha), await configFingerprint(new Map(), "python"), "python");
  const tsKey = async (sha: string) =>
    snapshotKeyFor(ident(sha), await configFingerprint(new Map(), "typescript"), "typescript");

  it("answers a shard stored for the same commit", async () => {
    expect(checkShard(await pyKey(A), await pyKey(A))).toEqual({ ok: true });
  });

  it("refuses a Python shard stored for another commit (wrong-commit protection)", async () => {
    const v = checkShard(await pyKey(B), await pyKey(A));
    expect(v).toEqual({ ok: false, action: "refuse", mismatched: ["sha"] });
  });

  it("gives reindex, never an answer, when a TypeScript shard is looked up as Python", async () => {
    const v = checkShard(await pyKey(A), await tsKey(A));
    expect(v.ok).toBe(false);
    expect(v).toMatchObject({ action: "reindex" });
    expect(v).toMatchObject({ mismatched: expect.arrayContaining(["analyzer"]) });
  });

  it("gives reindex when a Python shard is looked up as TypeScript", async () => {
    const v = checkShard(await tsKey(A), await pyKey(A));
    expect(v).toMatchObject({ ok: false, action: "reindex" });
  });

  it("still refuses a cross-language shard for another commit", async () => {
    expect(checkShard(await pyKey(B), await tsKey(A))).toMatchObject({ ok: false, action: "refuse" });
  });

  it("reindexes a shard built by another engine build with the same Pyright version", async () => {
    const wanted = await pyKey(A);
    const stored = { ...wanted, analyzer: { id: wanted.analyzer.id, version: `${PYRIGHT_VERSION}+000000000000` } };
    expect(checkShard(wanted, stored)).toEqual({ ok: false, action: "reindex", mismatched: ["analyzer"] });
  });
});
