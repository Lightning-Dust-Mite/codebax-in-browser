// End-to-end contract: a codeload-shaped tarball goes through extractSnapshot and its `files` feed the TypeScript indexer
// unchanged. Lives in the analyzer-zone-adjacent test tree only; the extractor itself never imports the indexer.
import { describe, expect, it } from "vitest";
import { hitAt } from "../../tests/support/shardQuery";
import { repoTarball } from "../../tests/support/tarWriter";
import { loadLibFiles } from "../../tests/support/tsLibs";
import { indexSnapshot } from "../indexer/ts/indexSnapshot";
import { extractSnapshot } from "./extract";
import { makeSnapshotIdentity, type SnapshotIdentity } from "./identity";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const id = makeSnapshotIdentity({ repoId: 7, sha: SHA, owner: "octo", repo: "tiny" }) as SnapshotIdentity;

const sources = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, module: "esnext", target: "es2022" } }),
  "src/math.ts": ["export function add(x: number, y: number): number {", "  return x + y;", "}"].join("\n"),
  "src/main.ts": ['import { add } from "./math";', "export const total = add(1, 2);"].join("\n"),
};
const noise = {
  "README.md": "# tiny",
  "docs/diagram.png": "not an image",
  "package-lock.json": "{}",
  "script.sh": "rm -rf /",
};

describe("snapshot -> TypeScript indexer", () => {
  it("indexes the extracted files and resolves a cross-file reference; non-allowlisted files never reach the indexer", async () => {
    const out = await extractSnapshot(repoTarball(`tiny-${SHA}`, { ...sources, ...noise }), id);
    expect(out.status).toBe("complete");
    if (out.status !== "complete") return;
    expect([...out.files.keys()]).toEqual(["src/main.ts", "src/math.ts", "tsconfig.json"]);

    const indexed = indexSnapshot(out.files, { libFiles: loadLibFiles(), inferredLib: ["lib.es5.d.ts"] });
    expect(indexed.status).toBe("complete");
    if (indexed.status === "cancelled") return;
    expect(indexed.coverage.files.skipped).toBe(0);
    expect(indexed.coverage.files.indexed).toBe(2);
    expect(hitAt(indexed.shards, sources, "src/main.ts", 2, "add")).toEqual({
      kind: "definition",
      path: "src/math.ts",
      line: 1,
      start: 16,
    });
  });

  it("a partial extraction stays visibly partial and the indexer still runs on what was kept", async () => {
    const gz = repoTarball(`tiny-${SHA}`, { ...sources, "src/huge.ts": `export const big = "${"x".repeat(5000)}";` });
    const out = await extractSnapshot(gz, id, { limits: { maxFileBytes: 4000 } });
    expect(out.status).toBe("partial");
    if (out.status !== "partial") return;
    expect(out.coverage.droppedByReason).toEqual({ "file-too-large": 1 });
    const indexed = indexSnapshot(out.files, { libFiles: loadLibFiles(), inferredLib: ["lib.es5.d.ts"] });
    expect(indexed.status).toBe("complete");
  });
});
