import { describe, expect, it } from "vitest";
import { isWellFormedKey } from "../snapshot";
import { makeSnapshotIdentity } from "../snapshot/identity";
import { configFingerprint, languageOfPath, snapshotKeyFor, TS_ANALYZER } from "./analysisKey";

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
