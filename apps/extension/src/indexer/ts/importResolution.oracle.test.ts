// Import-resolution differential oracle (CIB-41, gap G6 of docs/engineering/TS-PROJECT-SHAPE-SUPPORT.md).
// Each synthetic fixture is resolved twice with TypeScript's own `ts.resolveModuleName`:
//   - "tsc": a real temp directory (node_modules and symlinks included), options from `ts.getParsedCommandLineOfConfigFile`, the real
//     file system host. This is what a user's editor would do.
//   - "ours": what the extension does: the snapshot VFS (`createSnapshotVfs`, no node_modules, as `snapshot/extract.ts` excludes
//     them) and the options `planProjects` derives for the config.
// A query in `agree` must give the same (file, external, extension) on both sides. A query in `gaps` must DIFFER, in the recorded
// way: when a gap closes the test fails and the gap record (and the support envelope document) must be updated.
// Node only, no network, nothing from the fixtures is executed: they are JSON and empty or one-line .ts files.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { createSnapshotVfs } from "./host";
import { planProjects, sanitizeOptions } from "./projects";

type Query = { from: string; spec: string; mode?: ts.ResolutionMode; none?: true };
type Resolved = { file: string; external: boolean; ext: string } | undefined;
type Fixture = {
  files: Record<string, string>;
  links?: Record<string, string>;
  config: string;
  agree: Query[];
  /** Queries on which the two sides differ today; `ours` is the exact result the extension gives. */
  gaps?: { id: string; query: Query; ours: Resolved; why: string }[];
};

const tmpRoots: string[] = [];
afterAll(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

function materialize(fx: Fixture): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cbx-imp-oracle-")));
  tmpRoots.push(root);
  for (const [rel, text] of Object.entries(fx.files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  for (const [from, to] of Object.entries(fx.links ?? {})) {
    fs.mkdirSync(path.dirname(path.join(root, from)), { recursive: true });
    fs.symlinkSync(path.join(root, to), path.join(root, from), "dir");
  }
  return root;
}

const norm = (r: ts.ResolvedModuleFull | undefined, root: string): Resolved =>
  r === undefined
    ? undefined
    : {
        file: r.resolvedFileName.startsWith(root) ? r.resolvedFileName.slice(root.length) : r.resolvedFileName,
        external: r.isExternalLibraryImport === true,
        ext: r.extension,
      };

function tscSide(fx: Fixture): (q: Query) => Resolved {
  const root = materialize(fx);
  const parsed = ts.getParsedCommandLineOfConfigFile(
    path.join(root, fx.config),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
      },
    },
  );
  if (parsed === undefined) throw new Error("no parse");
  const options = sanitizeOptions(parsed.options);
  const host = ts.createCompilerHost(options);
  return (q) =>
    norm(
      ts.resolveModuleName(q.spec, path.join(root, q.from), options, host, undefined, undefined, q.mode).resolvedModule,
      root,
    );
}

function oursSide(fx: Fixture): (q: Query) => Resolved {
  const kept = Object.fromEntries(Object.entries(fx.files).filter(([k]) => !k.split("/").includes("node_modules")));
  const vfs = createSnapshotVfs(snapshotOf(kept), loadLibFiles(), () => false);
  const plan = planProjects(vfs);
  const c = plan.configs.find((x) => x.path === fx.config);
  if (c === undefined) throw new Error("config not planned");
  expect(c.partialReasons).toEqual([]);
  return (q) =>
    norm(
      ts.resolveModuleName(q.spec, `/${q.from}`, c.options, vfs.compilerHost, undefined, undefined, q.mode)
        .resolvedModule,
      "",
    );
}

const lib = (n: string): string => `export const ${n} = 1;\n`;
const cfg = (compilerOptions: object, extra: object = {}): string => JSON.stringify({ compilerOptions, ...extra });
const CJS = ts.ModuleKind.CommonJS;
const ESM = ts.ModuleKind.ESNext;

const fixtures: Record<string, Fixture> = {
  "relative: extensionless, index, .js to .ts, explicit .ts, json (bundler)": {
    config: "tsconfig.json",
    files: {
      "tsconfig.json": cfg({
        moduleResolution: "bundler",
        module: "esnext",
        resolveJsonModule: true,
        allowImportingTsExtensions: true,
        noEmit: true,
      }),
      "src/a.ts": "",
      "src/b.ts": lib("b"),
      "src/c.tsx": lib("c"),
      "src/dir/index.ts": lib("d"),
      "src/d.d.ts": "export declare const x: number;\n",
      "src/data.json": "{}",
      "src/e.mts": lib("e"),
      "src/pkgdir/package.json": '{"types":"./types/main.d.ts"}',
      "src/pkgdir/types/main.d.ts": "export {};\n",
    },
    agree: [
      { from: "src/a.ts", spec: "./b" },
      { from: "src/a.ts", spec: "./b.js" },
      { from: "src/a.ts", spec: "./b.ts" },
      { from: "src/a.ts", spec: "./c" },
      { from: "src/a.ts", spec: "./dir" },
      { from: "src/a.ts", spec: "./dir/" },
      { from: "src/a.ts", spec: "./d" },
      { from: "src/a.ts", spec: "./data.json" },
      { from: "src/a.ts", spec: "./e.mjs" },
      { from: "src/a.ts", spec: "./pkgdir" },
      { from: "src/a.ts", spec: "./missing", none: true },
      { from: "src/a.ts", spec: "../src/b" },
    ],
  },
  "relative under node10 and classic": {
    config: "tsconfig.json",
    files: {
      "tsconfig.json": cfg({ moduleResolution: "node10", module: "commonjs", allowJs: true }),
      "src/a.ts": "",
      "src/b.ts": lib("b"),
      "src/j.js": "",
      "src/dir/index.js": "",
    },
    agree: [
      { from: "src/a.ts", spec: "./b" },
      { from: "src/a.ts", spec: "./j" },
      { from: "src/a.ts", spec: "./dir" },
      { from: "src/a.ts", spec: "./b.js" },
    ],
  },
  "node16: ESM needs extensions, CJS does not, package type decides": {
    config: "tsconfig.json",
    files: {
      "tsconfig.json": cfg({ moduleResolution: "node16", module: "node16" }),
      "package.json": '{"name":"app","type":"module"}',
      "src/a.ts": "",
      "src/b.ts": lib("b"),
      "src/c.cts": "",
      "src/d.mts": lib("d"),
      "src/dir/index.ts": lib("i"),
    },
    agree: [
      { from: "src/a.ts", spec: "./b.js", mode: ESM },
      { from: "src/a.ts", spec: "./b", mode: ESM, none: true },
      { from: "src/a.ts", spec: "./b", mode: CJS },
      { from: "src/a.ts", spec: "./dir", mode: ESM, none: true },
      { from: "src/a.ts", spec: "./dir", mode: CJS },
      { from: "src/a.ts", spec: "./dir/index.js", mode: ESM },
      { from: "src/a.ts", spec: "./d.mjs", mode: ESM },
      { from: "src/c.cts", spec: "./b", mode: CJS },
    ],
  },
  "baseUrl and paths: wildcard, exact, fallback list, no-match": {
    config: "tsconfig.json",
    files: {
      "tsconfig.json": cfg({
        moduleResolution: "bundler",
        module: "esnext",
        baseUrl: ".",
        paths: {
          "@/*": ["src/*"],
          "~lib": ["src/lib/index.ts"],
          "fb/*": ["nope/*", "src/fallback/*"],
          "#x/*.js": ["src/x/*.ts"],
        },
      }),
      "src/a.ts": "",
      "src/util.ts": lib("u"),
      "src/lib/index.ts": lib("l"),
      "src/fallback/q.ts": lib("q"),
      "src/x/y.ts": lib("y"),
    },
    agree: [
      { from: "src/a.ts", spec: "@/util" },
      { from: "src/a.ts", spec: "@/lib" },
      { from: "src/a.ts", spec: "~lib" },
      { from: "src/a.ts", spec: "fb/q" },
      { from: "src/a.ts", spec: "#x/y.js" },
      { from: "src/a.ts", spec: "src/util" },
      { from: "src/a.ts", spec: "@/missing", none: true },
    ],
  },
  "paths without baseUrl, and paths declared in a relative extends base": {
    config: "apps/web/tsconfig.json",
    files: {
      "tsconfig.base.json": cfg({
        moduleResolution: "bundler",
        module: "esnext",
        paths: { "@core/*": ["./packages/core/src/*"] },
      }),
      "apps/web/tsconfig.json": cfg(
        { paths: { "@app/*": ["./src/*"] }, baseUrl: undefined },
        { extends: "../../tsconfig.base.json", include: ["src"] },
      ),
      "apps/web/src/a.ts": "",
      "apps/web/src/m.ts": lib("m"),
      "packages/core/src/k.ts": lib("k"),
    },
    agree: [
      { from: "apps/web/src/a.ts", spec: "@app/m" },
      // the base's `paths` is relative to the base file, not to the extending config; the leaf's `paths` replaces it entirely
      { from: "apps/web/src/a.ts", spec: "@core/k", none: true },
    ],
  },
  "base declares baseUrl and paths: resolved against the base directory": {
    config: "apps/web/tsconfig.json",
    files: {
      "config/base.json": cfg({
        moduleResolution: "bundler",
        module: "esnext",
        baseUrl: "../shared",
        paths: { "s/*": ["*"] },
      }),
      "apps/web/tsconfig.json": cfg({}, { extends: "../../config/base.json", include: ["src"] }),
      "apps/web/src/a.ts": "",
      "shared/h.ts": lib("h"),
    },
    agree: [
      { from: "apps/web/src/a.ts", spec: "s/h" },
      { from: "apps/web/src/a.ts", spec: "h" },
    ],
  },
  "rootDirs and moduleSuffixes": {
    config: "tsconfig.json",
    files: {
      "tsconfig.json": cfg({
        moduleResolution: "bundler",
        module: "esnext",
        rootDirs: ["src", "generated"],
        moduleSuffixes: [".ios", ""],
      }),
      "src/a.ts": "",
      "generated/g.ts": lib("g"),
      "src/p.ios.ts": lib("pi"),
      "src/p.ts": lib("p"),
    },
    agree: [
      { from: "src/a.ts", spec: "./g" },
      { from: "src/a.ts", spec: "./p" },
    ],
  },
  "project references: composite packages reached by relative path and by paths alias": {
    config: "apps/web/tsconfig.json",
    files: {
      "tsconfig.json": '{"files":[],"references":[{"path":"apps/web"},{"path":"packages/lib"}]}',
      "apps/web/tsconfig.json": cfg(
        {
          composite: true,
          moduleResolution: "bundler",
          module: "esnext",
          paths: { "@lib/*": ["../../packages/lib/src/*"] },
        },
        { include: ["src"], references: [{ path: "../../packages/lib" }] },
      ),
      "apps/web/src/a.ts": "",
      "packages/lib/tsconfig.json": cfg(
        { composite: true, moduleResolution: "bundler", module: "esnext", outDir: "dist", rootDir: "src" },
        { include: ["src"] },
      ),
      "packages/lib/src/index.ts": lib("i"),
      "packages/lib/src/util.ts": lib("u"),
    },
    agree: [
      { from: "apps/web/src/a.ts", spec: "../../../packages/lib/src/util" },
      { from: "apps/web/src/a.ts", spec: "@lib/util" },
      { from: "apps/web/src/a.ts", spec: "@lib/index" },
    ],
  },
  "package.json imports (#internal) and self-name with exports, node16": {
    config: "tsconfig.json",
    files: {
      "tsconfig.json": cfg({ moduleResolution: "node16", module: "node16" }),
      "package.json": JSON.stringify({
        name: "selfpkg",
        type: "module",
        imports: { "#int/*": "./src/int/*.ts" },
        exports: { ".": "./src/index.ts", "./sub": "./src/sub.ts" },
      }),
      "src/a.ts": "",
      "src/index.ts": lib("i"),
      "src/sub.ts": lib("s"),
      "src/int/z.ts": lib("z"),
    },
    agree: [
      { from: "src/a.ts", spec: "#int/z", mode: ESM },
      { from: "src/a.ts", spec: "selfpkg", mode: ESM },
      { from: "src/a.ts", spec: "selfpkg/sub", mode: ESM },
      { from: "src/a.ts", spec: "selfpkg/none", mode: ESM, none: true },
    ],
  },
  "bare specifiers with no node_modules anywhere agree (both unresolved)": {
    config: "tsconfig.json",
    files: { "tsconfig.json": cfg({ moduleResolution: "bundler", module: "esnext" }), "src/a.ts": "" },
    agree: [
      { from: "src/a.ts", spec: "react", none: true },
      { from: "src/a.ts", spec: "@scope/pkg", none: true },
      { from: "src/a.ts", spec: "node:fs", none: true },
    ],
  },
  "node_modules stubs, @types and workspace links exist only for tsc (the snapshot has no node_modules)": {
    config: "apps/web/tsconfig.json",
    files: {
      "apps/web/tsconfig.json": cfg({ moduleResolution: "bundler", module: "esnext" }, { include: ["src"] }),
      "apps/web/src/a.ts": "",
      "apps/web/node_modules/lodash/package.json": '{"name":"lodash","version":"4.0.0","types":"index.d.ts"}',
      "apps/web/node_modules/lodash/index.d.ts": "export {};\n",
      "apps/web/node_modules/@types/stub/index.d.ts": "export {};\n",
      "packages/ui/package.json": '{"name":"@acme/ui","version":"0.0.0","types":"src/index.ts"}',
      "packages/ui/src/index.ts": lib("ui"),
    },
    links: { "apps/web/node_modules/@acme/ui": "packages/ui" },
    agree: [],
    gaps: [
      {
        id: "G6-dep-stub",
        query: { from: "apps/web/src/a.ts", spec: "lodash" },
        ours: undefined,
        why: "dependencies are not in the snapshot; tsc finds the .d.ts under node_modules",
      },
      {
        id: "G6-at-types",
        query: { from: "apps/web/src/a.ts", spec: "stub" },
        ours: undefined,
        why: "@types packages are not in the snapshot",
      },
      {
        id: "G6-workspace-link",
        query: { from: "apps/web/src/a.ts", spec: "@acme/ui" },
        ours: undefined,
        why: "a workspace package imported by name needs the node_modules link, which the snapshot lacks (only `extends` follows workspace links, projects.ts:256-300); tsc resolves it to the package source",
      },
    ],
  },
};

describe("import resolution: the extension's snapshot host against tsc on a real directory", () => {
  it("runs against the pinned TypeScript", () => {
    expect(ts.version).toBe("5.9.3");
  });

  for (const [name, fx] of Object.entries(fixtures)) {
    describe(name, () => {
      const tsc = (): ((q: Query) => Resolved) => tscSide(fx);
      const ours = (): ((q: Query) => Resolved) => oursSide(fx);
      for (const q of fx.agree)
        it(`agrees on ${JSON.stringify(q.spec)} from ${q.from}${q.mode === undefined ? "" : ` (mode ${q.mode})`}`, () => {
          const want = tsc()(q);
          // not vacuous: unless the query is marked `none`, tsc must resolve it
          if (q.none === true) expect(want).toBeUndefined();
          else expect(want).toBeDefined();
          expect(ours()(q)).toEqual(want);
        });
      for (const g of fx.gaps ?? [])
        it(`EXPECTED GAP ${g.id}: ${g.query.spec} (${g.why})`, () => {
          const want = tsc()(g.query);
          expect(want).toBeDefined(); // tsc does resolve it, otherwise this is not a gap
          expect(ours()(g.query)).toEqual(g.ours);
          expect(ours()(g.query)).not.toEqual(want);
        });
    });
  }
});
