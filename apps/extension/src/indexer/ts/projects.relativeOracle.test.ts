// Differential oracle for relative-config shapes (CIB-41, acceptance 3: navigation stays correct or abstains explicitly, never
// silently wrong on real project layouts): TypeScript's own getParsedCommandLineOfConfigFile runs over a real temp directory and
// planProjects, which only sees the in-memory snapshot, must pick the same root files for every config of the plan. Node only,
// no network; nothing is executed from the fixtures: they are JSON and one-line .ts/.js files.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { createSnapshotVfs } from "./host";
import { planProjects } from "./projects";

const E = "export const x = 1;";
const CD = "$" + "{configDir}";
const tmpRoots: string[] = [];
afterAll(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

/** A common tree of sources and decoys; each fixture adds its own config files on top. */
const tree = (configs: Record<string, string>): Record<string, string> => ({
  "src/a.ts": E,
  "src/b.tsx": E,
  "src/c.js": E,
  "src/d.jsx": E,
  "src/e.mts": E,
  "src/f.cts": E,
  "src/g.d.ts": E,
  "src/h.d.mts": E,
  "src/i.json": "{}",
  "src/q.mjs": E,
  "src/r.cjs": E,
  "src/sub/j.ts": E,
  "src/sub/k.test.ts": E,
  "lib/l.ts": E,
  "dist/m.ts": E,
  "build/n.ts": E,
  "out/o.ts": E,
  "types/p.d.ts": E,
  ...configs,
});

const fixtures: Record<string, Record<string, string>> = {
  "empty config": tree({ "tsconfig.json": "{}" }),
  allowJs: tree({ "tsconfig.json": '{"compilerOptions":{"allowJs":true}}' }),
  "outDir leaves the default include": tree({ "tsconfig.json": '{"compilerOptions":{"outDir":"dist"}}' }),
  "nested outDir with allowJs": tree({ "tsconfig.json": '{"compilerOptions":{"outDir":"build/x","allowJs":true}}' }),
  "declarationDir leaves the default include": tree({
    "tsconfig.json": '{"compilerOptions":{"declarationDir":"out","declaration":true}}',
  }),
  "include a directory": tree({ "tsconfig.json": '{"include":["src"]}' }),
  "include dot with an exclude": tree({ "tsconfig.json": '{"include":["."],"exclude":["dist"]}' }),
  "glob include with globbed excludes": tree({
    "tsconfig.json": '{"include":["src/**/*"],"exclude":["**/*.test.ts","src/sub"]}',
  }),
  "files beside include": tree({ "tsconfig.json": '{"files":["lib/l.ts"],"include":["src/*.ts"]}' }),
  "files only": tree({ "tsconfig.json": '{"files":["lib/l.ts","src/a.ts"]}' }),
  "json is not a root without an explicit entry": tree({
    "tsconfig.json": '{"include":["src/**/*"],"compilerOptions":{"resolveJsonModule":true}}',
  }),
  "question mark and extension wildcards": tree({ "tsconfig.json": '{"include":["src/?.ts","src/*.mts"]}' }),
  "double star": tree({ "tsconfig.json": '{"include":["**/*.ts"]}' }),
  "dot files and dot directories": tree({
    ".hidden/z.ts": E,
    "src/.dot.ts": E,
    "tsconfig.json": '{"include":["**/*"]}',
  }),
  "vendored node_modules stays out of the default include": tree({
    "node_modules/q/i.ts": E,
    "tsconfig.json": '{"exclude":["dist"]}',
  }),
  "uppercase extension": tree({ "src/UP.TS": E, "tsconfig.json": '{"include":["src"]}' }),
  jsconfig: tree({ "jsconfig.json": "{}" }),
  "base outDir is relative to the base": tree({
    "base/tsconfig.json": '{"compilerOptions":{"outDir":"../dist"}}',
    "tsconfig.json": '{"extends":"./base/tsconfig.json"}',
  }),
  "base exclude is relative to the base": tree({
    "base/tsconfig.json": '{"exclude":["../src/sub"]}',
    "tsconfig.json": '{"extends":"./base/tsconfig.json","include":["src"]}',
  }),
  "extends array, the last include wins": tree({
    "b1.json": '{"include":["src/*.ts"]}',
    "b2.json": '{"include":["lib"]}',
    "tsconfig.json": '{"extends":["./b1.json","./b2.json"]}',
  }),
  "nested config takes its own files": tree({
    "tsconfig.json": "{}",
    "src/tsconfig.json": '{"include":["sub"]}',
  }),
  "solution style with referenced configs": tree({
    "tsconfig.json": '{"files":[],"references":[{"path":"./tsconfig.app.json"},{"path":"./tsconfig.node.json"}]}',
    "tsconfig.app.json": '{"compilerOptions":{"paths":{"@/*":["./src/*"]}},"include":["src"]}',
    "tsconfig.node.json": '{"include":["lib"]}',
  }),
  "reference to a directory": tree({
    "tsconfig.json": '{"files":[],"references":[{"path":"packages/a"}]}',
    "packages/a/tsconfig.json": '{"compilerOptions":{"allowJs":true}}',
    "packages/a/a.ts": E,
    "packages/a/b.js": E,
  }),
  "configDir in the config's own include and exclude": tree({
    "tsconfig.json": JSON.stringify({ include: [`${CD}/src`, `${CD}/lib`], exclude: [`${CD}/src/sub`] }),
  }),
  "configDir in own files": tree({
    "tsconfig.json": JSON.stringify({ files: [`${CD}/lib/l.ts`, `${CD}/src/a.ts`] }),
  }),
  "configDir in other case is no template": tree({
    "tsconfig.json": JSON.stringify({ include: [`${CD.toUpperCase()}/src`, "lib"] }),
  }),
  "configDir of a base anchors at the extending config": tree({
    "base/tsconfig.json": JSON.stringify({ include: [`${CD}/src`], exclude: [`${CD}/src/sub`] }),
    "app/tsconfig.json": '{"extends":"../base/tsconfig.json"}',
    "app/src/z.ts": E,
    "app/src/sub/y.ts": E,
  }),
  "configDir through a two-level extends chain": tree({
    "base/a.json": JSON.stringify({ include: [`${CD}/src`, "./dist"] }),
    "base/b.json": '{"extends":"./a.json"}',
    "app/tsconfig.json": '{"extends":"../base/b.json"}',
    "app/src/z.ts": E,
  }),
  "configDir in a base outDir keeps the default include clear of it": tree({
    "base/tsconfig.json": JSON.stringify({ compilerOptions: { outDir: `${CD}/dist` } }),
    "app/tsconfig.json": '{"extends":"../base/tsconfig.json"}',
    "app/dist/y.ts": E,
    "app/src/z.ts": E,
  }),
  "configDir in the config's own outDir": tree({
    "tsconfig.json": JSON.stringify({ compilerOptions: { outDir: `${CD}/dist` } }),
  }),
  "comments, trailing commas and a byte order mark": tree({
    "tsconfig.json": '﻿{\n // c\n "include":["src",], /* x */\n}',
  }),
};

function materialize(files: Record<string, string>): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cbx-rel-oracle-")));
  tmpRoots.push(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

function tscRoots(root: string, config: string): string[] {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    path.join(root, config),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
      },
    },
  );
  if (parsed === undefined) throw new Error("no parse");
  return parsed.fileNames.map((f) => f.slice(root.length)).sort();
}

describe("planProjects against TypeScript on a real directory", () => {
  for (const [name, files] of Object.entries(fixtures)) {
    it(`${name}: every config of the plan selects the files tsc selects, and none is partial`, () => {
      const root = materialize(files);
      const plan = planProjects(createSnapshotVfs(snapshotOf(files), loadLibFiles()));
      expect(plan.configs.length).toBeGreaterThan(0);
      for (const cfg of plan.configs) {
        expect(cfg.partialReasons, cfg.path).toEqual([]);
        expect([...cfg.rootNames].sort(), cfg.path).toEqual(tscRoots(root, cfg.path));
      }
    });
  }

  it("lets an explicit node_modules include differ from tsc by design: the vendored files fall to the inferred project", () => {
    const files = tree({ "node_modules/q/i.ts": E, "tsconfig.json": '{"include":["node_modules/q"]}' });
    const root = materialize(files);
    const plan = planProjects(createSnapshotVfs(snapshotOf(files), loadLibFiles()));
    expect(tscRoots(root, "tsconfig.json")).toEqual(["/node_modules/q/i.ts"]);
    expect(plan.configs[0]?.rootNames).toEqual([]);
    expect(plan.inferred).toContain("node_modules/q/i.ts");
  });
});
