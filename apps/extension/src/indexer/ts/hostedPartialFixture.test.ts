import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { cellsOf, indexFiles, isServed, tierABlock } from "../../../tests/support/tierA";
import { ky } from "../../../tests/support/tierAFixtures";

// The hosted real-Chrome fixture (tools/chrome-e2e/fixture.mjs PARTIAL_FILES) is the one the CIB-97 hosted run serves from: it must be a build
// whose index is partial, carries the serving tag, serves the cross-file `add` at src/main.ts:4 and never serves the member access `inc`.
const FIXTURE = pathToFileURL(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../tools/chrome-e2e/fixture.mjs"),
).href;
type Fixture = {
  PARTIAL_FILES: Record<string, string>;
  FILES: Record<string, string>;
  locate: (file: string, line: number, token: string, nth?: number) => number;
};

describe("hosted partial fixture is a Tier A build", () => {
  it("is partial, tagged, serves `add` across files and abstains on the member access", async () => {
    const { PARTIAL_FILES, locate } = (await import(/* @vite-ignore */ FIXTURE)) as Fixture;
    const out = indexFiles(PARTIAL_FILES, { inputComplete: true });
    expect(out.status).toBe("partial");
    expect(tierABlock(out)).toBeDefined();
    const cells = cellsOf(out.shards);
    const at = (line: number, token: string) => {
      const c = locate("src/main.ts", line, token);
      return [...cells].find(([k]) => k.startsWith(`src/main.ts|${line}|${c}|`))?.[1];
    };
    expect(isServed(at(4, "add"))).toBe(true);
    expect(at(4, "add")).toMatch(/^D:src\/util\.ts:1:/);
    expect(isServed(at(4, "inc"))).toBe(false);
  });

  it("the harness's ky-like copy (tools/chrome-e2e/kyFixture.mjs) equals the extension fixture", async () => {
    const copy = (await import(/* @vite-ignore */ FIXTURE.replace("fixture.mjs", "kyFixture.mjs"))) as {
      ky: Record<string, string>;
    };
    expect(copy.ky).toEqual(ky);
  });
});
