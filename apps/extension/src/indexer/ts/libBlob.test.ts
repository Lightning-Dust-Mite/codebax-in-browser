import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { bundledLibs, libRoots, packLibs } from "../../../scripts/offscreenLibs";
import { snapshotOf } from "../../../tests/support/tsLibs";
import { lintOffscreen } from "../../gates/manifest-lint";
import { indexSnapshot } from "./indexSnapshot";
import { LIB_BLOB } from "./libBlob";
import { decodeLibs, LIB_BLOB_MAGIC } from "./libCodec";
import { libClosure, libFileName, referencedLibs } from "./libSet";
import { DEFAULT_INFERRED_LIB } from "./projects";

const libDir = path.dirname(createRequire(import.meta.url).resolve("typescript"));
const read = (name: string): string | undefined =>
  fs.existsSync(path.join(libDir, name)) ? fs.readFileSync(path.join(libDir, name), "utf8") : undefined;

describe("libSet", () => {
  it("maps reference names like the compiler", () => {
    expect(libFileName("ES2015.Core")).toBe("lib.es2015.core.d.ts");
    expect(referencedLibs("/// <reference lib=\"es2015.core\" />\n/// <reference lib='dom'/>\nvar x;")).toEqual([
      "lib.es2015.core.d.ts",
      "lib.dom.d.ts",
    ]);
  });

  it("closes over references and reports what it cannot read", () => {
    const files: Record<string, string> = {
      "lib.a.d.ts": '/// <reference lib="b" />\n/// <reference lib="c" />',
      "lib.b.d.ts": '/// <reference lib="a" />',
    };
    expect(libClosure(["lib.a.d.ts"], (n) => files[n])).toEqual({
      names: ["lib.a.d.ts", "lib.b.d.ts"],
      missing: ["lib.c.d.ts"],
    });
  });
});

describe("the bundled lib set", () => {
  const libs = bundledLibs(libDir);

  it("is closed: no shipped lib references a lib that is not shipped", () => {
    for (const [name, text] of libs)
      for (const ref of referencedLibs(text)) expect(libs.has(ref), `${name} -> ${ref}`).toBe(true);
  });

  it("contains the inferred project's libs and the default lib of every compiler target", () => {
    for (const name of DEFAULT_INFERRED_LIB) expect(libs.has(name)).toBe(true);
    for (const name of libRoots()) expect(libs.has(name)).toBe(true);
    const targets = Object.values(ts.ScriptTarget).filter((v): v is number => typeof v === "number" && v >= 1);
    for (const target of targets) expect(libs.has(ts.getDefaultLibFileName({ target }))).toBe(true);
  });

  it("leaves out the worker globals lib (no default lib references it) and is not trivially small", () => {
    expect(libs.has("lib.webworker.d.ts")).toBe(false);
    expect(libs.size).toBeGreaterThan(40);
  });

  it("packs to a string the codec reads back byte for byte", async () => {
    const blob = packLibs(libs);
    expect(blob.startsWith(LIB_BLOB_MAGIC)).toBe(true);
    const back = await decodeLibs(blob);
    expect(back).not.toBeNull();
    expect(new Map(back)).toEqual(libs);
  });

  it("packs deterministically", () => {
    expect(packLibs(libs)).toBe(packLibs(new Map([...libs].reverse())));
  });

  it("keeps the offscreen lint green where the plain lib text would not be", () => {
    const blob = packLibs(libs);
    expect(lintOffscreen(`export const LIB_BLOB = ${JSON.stringify(blob)};`)).toEqual([]);
    const plain = [...libs.values()].join("\n");
    expect(lintOffscreen(plain).length).toBeGreaterThan(0); // fetch, XMLHttpRequest, WebSocket, eval(... in lib.dom / lib.es5
  });

  describe("indexing with only the shipped libs", () => {
    let decoded: ReadonlyMap<string, string>;
    beforeAll(async () => {
      decoded = (await decodeLibs(packLibs(libs))) as ReadonlyMap<string, string>;
    });

    it("finds no missing lib for the inferred project or a config without `lib` at any target", () => {
      const src = { "src/a.ts": "export const a = [1].map((x) => x + 1);\nexport class C {}\n" };
      for (const target of ["es5", "es2015", "es2020", "es2022", "esnext"]) {
        const files = { ...src, "tsconfig.json": JSON.stringify({ compilerOptions: { target }, include: ["src"] }) };
        const out = indexSnapshot(snapshotOf(files), { libFiles: decoded });
        expect(out.coverage.missingLibs, target).toEqual([]);
      }
      expect(indexSnapshot(snapshotOf(src), { libFiles: decoded }).coverage.missingLibs).toEqual([]);
    });

    it("reports a lib it does not ship instead of pretending it was there", () => {
      const files = {
        "src/a.ts": "export const a = 1;\n",
        "tsconfig.json": JSON.stringify({ compilerOptions: { lib: ["webworker"] }, include: ["src"] }),
      };
      expect(indexSnapshot(snapshotOf(files), { libFiles: decoded }).coverage.missingLibs).toContain(
        "lib.webworker.d.ts",
      );
    });
  });
});

describe("the placeholder", () => {
  it("is empty in source, which decodes to no libs (answered libs-unavailable), and so do malformed blobs", async () => {
    expect(LIB_BLOB).toBe("");
    expect(await decodeLibs(LIB_BLOB)).toBeNull();
    expect(await decodeLibs(`${LIB_BLOB_MAGIC}not base64 !!!`)).toBeNull();
    expect(await decodeLibs(`${LIB_BLOB_MAGIC}${btoa("not gzip")}`)).toBeNull();
    expect(await decodeLibs("CBXLIB0:AAAA")).toBeNull();
  });
});
