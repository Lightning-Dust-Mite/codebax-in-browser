import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// SEAL (CIB-31 slice B): test-only code must not reach production. No non-test file under apps/extension/src or apps/extension/entrypoints
// may import anything from a `tests/` directory or contain the marker string of the mock port.

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MARKER = "__CIB_TEST_ONLY_MOCK_PORT__";

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const isProduction = (f: string) => /\.(ts|tsx|js|mjs|cjs|mts|cts)$/.test(f) && !/\.test\.[cm]?[jt]sx?$/.test(f);

// A module specifier that names a `tests` directory: `from "../tests/x"`, `import("../../tests/x")`, `require("tests/x")`, `import "tests/x"`.
const TESTS_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`](?:[^"'`]*\/)?tests\//;

/** The reasons a production source text breaks the seal. */
export function sealViolations(text: string): string[] {
  const out: string[] = [];
  if (TESTS_SPECIFIER.test(text)) out.push("imports from tests/");
  if (text.includes(MARKER)) out.push("contains the test-only marker");
  return out;
}

const FILES = [path.join(EXT, "src"), path.join(EXT, "entrypoints")].flatMap(walk).filter(isProduction);

describe("test-only seal", () => {
  it("scans real production files", () => {
    expect(FILES.length).toBeGreaterThan(20);
    expect(FILES.some((f) => f.endsWith(path.join("entrypoints", "background.ts")))).toBe(true);
    expect(FILES.some((f) => f.endsWith(path.join("lazy", "transport.ts")))).toBe(true);
  });

  it.each(FILES.map((f) => path.relative(EXT, f)))("%s imports nothing from tests/ and has no mock marker", (rel) => {
    expect(sealViolations(fs.readFileSync(path.join(EXT, rel), "utf8"))).toEqual([]);
  });

  it("negative control: the check does fire", () => {
    expect(sealViolations('import { x } from "../../tests/support/mockChunkPort";')).toEqual(["imports from tests/"]);
    expect(sealViolations("const m = await import('../tests/support/a');")).toEqual(["imports from tests/"]);
    expect(sealViolations('import "tests/support/a";')).toEqual(["imports from tests/"]);
    expect(sealViolations(`const k = "${MARKER}";`)).toEqual(["contains the test-only marker"]);
  });

  it("negative control: a comment or an unrelated path is not a violation", () => {
    expect(sealViolations("// see tests/fixtures/github/README.md")).toEqual([]);
    expect(sealViolations('import { x } from "./latests/a";')).toEqual([]);
  });

  it("the mock port really carries the marker (the seal is not vacuous)", () => {
    const mock = fs.readFileSync(path.join(EXT, "tests/support/mockChunkPort.ts"), "utf8");
    expect(mock).toContain(MARKER);
  });
});
