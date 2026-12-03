import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PYRIGHT_COMMIT } from "../src/manifest.ts";
import { applyOverlay, OVERLAY_FILES } from "../src/overlay.ts";

const realOverlay = path.resolve(import.meta.dirname, "../overlay");

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "overlay-"));
}

function fakeOverlay(): string {
  const dir = tmp();
  for (const { from } of OVERLAY_FILES) fs.writeFileSync(path.join(dir, from), `// ${from}\n`);
  return dir;
}

const listAll = (dir: string): string[] =>
  fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((p) => fs.statSync(path.join(dir, p)).isFile());

describe("applyOverlay", () => {
  it("copies nothing and throws for any commit but the pinned one", () => {
    const overlay = fakeOverlay();
    const checkout = tmp();
    try {
      for (const bad of ["0".repeat(40), PYRIGHT_COMMIT.slice(0, 12), ""]) {
        expect(() => applyOverlay(checkout, bad, overlay)).toThrow(/refusing/);
      }
      expect(fs.readdirSync(checkout)).toEqual([]);
    } finally {
      fs.rmSync(overlay, { recursive: true, force: true });
      fs.rmSync(checkout, { recursive: true, force: true });
    }
  });
  it("copies every overlay file to its destination at the pinned commit and records source hashes", () => {
    const overlay = fakeOverlay();
    const checkout = tmp();
    try {
      const described = applyOverlay(checkout, `${PYRIGHT_COMMIT}\n`, overlay);
      expect(listAll(checkout).sort()).toEqual(OVERLAY_FILES.map((f) => f.to).sort());
      expect(described.map((f) => f.path)).toEqual(OVERLAY_FILES.map((f) => f.from).sort());
      for (const f of described) {
        const bytes = fs.readFileSync(path.join(overlay, f.path));
        expect(f.sha256).toBe(crypto.createHash("sha256").update(bytes).digest("hex"));
        expect(f.rawBytes).toBe(bytes.length);
      }
      for (const { from, to } of OVERLAY_FILES) {
        expect(fs.readFileSync(path.join(checkout, to), "utf8")).toBe(`// ${from}\n`);
      }
    } finally {
      fs.rmSync(overlay, { recursive: true, force: true });
      fs.rmSync(checkout, { recursive: true, force: true });
    }
  });
  it("never replaces a file the checkout already has", () => {
    const overlay = fakeOverlay();
    const checkout = tmp();
    try {
      const first = OVERLAY_FILES[0] as { from: string; to: string };
      fs.mkdirSync(path.dirname(path.join(checkout, first.to)), { recursive: true });
      fs.writeFileSync(path.join(checkout, first.to), "upstream");
      expect(() => applyOverlay(checkout, PYRIGHT_COMMIT, overlay)).toThrow(/overwrite/);
      expect(fs.readFileSync(path.join(checkout, first.to), "utf8")).toBe("upstream");
      expect(listAll(checkout)).toEqual([first.to]);
    } finally {
      fs.rmSync(overlay, { recursive: true, force: true });
      fs.rmSync(checkout, { recursive: true, force: true });
    }
  });
});

describe("applyOverlay conflicts", () => {
  it("writes nothing when a LATER overlay file already exists in the checkout", () => {
    const overlay = fakeOverlay();
    const checkout = tmp();
    try {
      const last = OVERLAY_FILES[OVERLAY_FILES.length - 1] as { from: string; to: string };
      fs.mkdirSync(path.dirname(path.join(checkout, last.to)), { recursive: true });
      fs.writeFileSync(path.join(checkout, last.to), "upstream");
      expect(() => applyOverlay(checkout, PYRIGHT_COMMIT, overlay)).toThrow(/overwrite/);
      expect(listAll(checkout)).toEqual([last.to]);
      expect(fs.readFileSync(path.join(checkout, last.to), "utf8")).toBe("upstream");
    } finally {
      fs.rmSync(overlay, { recursive: true, force: true });
      fs.rmSync(checkout, { recursive: true, force: true });
    }
  });
  it("does not write through a dangling symlink at a destination", () => {
    const overlay = fakeOverlay();
    const checkout = tmp();
    const outside = tmp();
    try {
      const first = OVERLAY_FILES[0] as { from: string; to: string };
      const target = path.join(outside, "victim.txt");
      fs.mkdirSync(path.dirname(path.join(checkout, first.to)), { recursive: true });
      fs.symlinkSync(target, path.join(checkout, first.to));
      expect(() => applyOverlay(checkout, PYRIGHT_COMMIT, overlay)).toThrow(/overwrite/);
      expect(fs.existsSync(target)).toBe(false);
    } finally {
      fs.rmSync(overlay, { recursive: true, force: true });
      fs.rmSync(checkout, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("the shipped overlay directory", () => {
  it("has exactly the files OVERLAY_FILES lists", () => {
    expect(fs.readdirSync(realOverlay).sort()).toEqual(OVERLAY_FILES.map((f) => f.from).sort());
  });
  it("keeps the engine free of upstream browser plumbing (XHR file system, browser connection, worker entry)", () => {
    const engine = fs.readFileSync(path.join(realOverlay, "codebaxEngine.ts"), "utf8");
    const code = engine
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("//"))
      .join("\n");
    expect(code).not.toMatch(/BrowserFileSystem|browserConnection|XMLHttpRequest|fetch\(|SharedArrayBuffer/);
    expect(code).toMatch(/NoAccessHost/);
    expect(code).toMatch(/CancellationToken\.None/);
  });
  describe("the engine's navigation API (source checks; it compiles only inside the pinned checkout)", () => {
    const code = fs
      .readFileSync(path.join(realOverlay, "codebaxEngine.ts"), "utf8")
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("//"))
      .join("\n");
    it("exports definitions, references and occurrences on the engine", () => {
      expect(code).toMatch(/definitions\(path: string, position: CodebaxPosition\)/);
      expect(code).toMatch(/references\(path: string, position: CodebaxPosition\)/);
      expect(code).toMatch(/occurrences\(path: string\)/);
    });
    it("is built on Pyright's own providers and named enums, never numeric enum values", () => {
      expect(code).toMatch(/DefinitionProvider\.getDefinitionsForNode/);
      expect(code).toMatch(/new ReferencesProvider\(/);
      expect(code).toMatch(/ParseNodeType\.Name/);
      expect(code).toMatch(/DeclarationType\.Alias/);
      expect(code).not.toMatch(/(nodeType|\.type)\s*[=!]==?\s*\d/);
      expect(code).not.toMatch(/\bconst\s+(NAME|ALIAS)\s*=\s*\d/);
    });
    it("does not slice paths by the length of a prefix and classifies every Pyright path through ./paths", () => {
      expect(code).not.toMatch(/\.slice\([^)]*(prefix|ROOT)[^)]*\)/);
      expect(code).toMatch(/classifyPath\(/);
      expect(code).toMatch(/classifyLocation\(/);
    });
    it("passes CancellationToken.None at each of the seven call sites and never a real token", () => {
      expect(code).not.toMatch(/new CancellationTokenSource|createCancellationToken/);
      expect([...code.matchAll(/CancellationToken\.None/g)]).toHaveLength(7);
      expect(code).toMatch(/getSourceMapper\(uri, CancellationToken\.None\)/);
      expect(code).toMatch(/getDefinitionsForNode\(mapper, ev, node, offset, CancellationToken\.None\)/);
      expect(code).toMatch(/program\.analyze\(undefined, CancellationToken\.None\)/);
      expect(code).toMatch(/new ReferencesProvider\(p, CancellationToken\.None,/);
      expect([...code.matchAll(/\}, CancellationToken\.None\);/g)]).toHaveLength(3); // program.run in definitions, occurrences, references
    });
  });
  it("keeps the snapshot file system free of imports from Pyright", () => {
    const text = fs.readFileSync(path.join(realOverlay, "snapshotFileSystem.ts"), "utf8");
    const specs = [...text.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1]);
    expect(specs).toEqual(["node:fs"]);
  });
});
