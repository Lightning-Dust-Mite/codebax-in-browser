// Differential oracle for workspace-package `extends` (CIB-93): TypeScript's own getParsedCommandLineOfConfigFile runs over a real
// temp directory in which the package is reachable as `node_modules/<name>` (a symlink, as a package manager would leave it);
// planProjects, which never touches node_modules, must agree on options and file names for every accepted fixture.
// Node only, no network, nothing is executed from the fixtures: they are JSON and empty .ts files.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { createSnapshotVfs } from "./host";
import { planProjects, sanitizeOptions } from "./projects";

type Fixture = { files: Record<string, string>; links: Record<string, string>; config: string };

const CD = "$" + "{configDir}";
const tmpRoots: string[] = [];
afterAll(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

function materialize(fx: Fixture): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cbx-ws-oracle-")));
  tmpRoots.push(root);
  for (const [rel, text] of Object.entries(fx.files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  for (const [from, to] of Object.entries(fx.links)) {
    fs.mkdirSync(path.dirname(path.join(root, from)), { recursive: true });
    fs.symlinkSync(path.join(root, to), path.join(root, from), "dir");
  }
  return root;
}

function strip(root: string, v: unknown): unknown {
  if (typeof v === "string") return v.split(root).join("");
  if (Array.isArray(v)) return v.map((x) => strip(root, x));
  if (v !== null && typeof v === "object")
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(root, x)]));
  return v;
}

function oracle(fx: Fixture): { options: unknown; fileNames: string[]; errors: number } {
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
  const options = strip(root, sanitizeOptions(parsed.options)) as Record<string, unknown>;
  delete options.configFilePath;
  return {
    options,
    fileNames: parsed.fileNames.map((f) => strip(root, f) as string).sort(),
    errors: parsed.errors.length,
  };
}

function ours(fx: Fixture) {
  const p = planProjects(createSnapshotVfs(snapshotOf(fx.files), loadLibFiles()));
  const c = p.configs.find((x) => x.path === fx.config);
  if (c === undefined) throw new Error("config not planned");
  const options = { ...c.options } as Record<string, unknown>;
  delete options.configFilePath;
  return { c, options, fileNames: [...c.rootNames].sort() };
}

const pkgs = {
  root: '{"name":"root","private":true}',
  cfg: (extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ name: "@acme/cfg", version: "1.4.0", ...extra }),
};

const accepted: Record<string, Fixture> = {
  "pnpm-style workspace:* with subpath and configDir": {
    config: "apps/web/tsconfig.json",
    files: {
      "package.json": pkgs.root,
      "apps/web/package.json": '{"name":"web","dependencies":{"@acme/cfg":"workspace:*"}}',
      "apps/web/tsconfig.json": '{"extends":"@acme/cfg/base.json","compilerOptions":{"target":"es2022"}}',
      "apps/web/src/a.ts": "",
      "apps/web/src/skip/b.ts": "",
      "apps/web/lib/c.ts": "",
      "packages/cfg/package.json": pkgs.cfg(),
      "packages/cfg/base.json": JSON.stringify({
        compilerOptions: {
          strict: true,
          outDir: "dist",
          declarationDir: `${CD}/types`,
          rootDir: CD,
        },
        include: [`${CD}/src`, `${CD}/lib`],
        exclude: [`${CD}/src/skip`],
      }),
    },
    links: { "apps/web/node_modules/@acme/cfg": "packages/cfg" },
  },
  "npm workspaces glob, tsconfig field, relative base chain": {
    config: "packages/app/tsconfig.json",
    files: {
      "package.json": '{"name":"root","workspaces":["packages/*"]}',
      "packages/app/package.json": '{"name":"app","dependencies":{"@acme/cfg":"^1.2.0"}}',
      "packages/app/tsconfig.json": '{"extends":"@acme/cfg","include":["src"]}',
      "packages/app/src/a.ts": "",
      "packages/cfg/package.json": pkgs.cfg({ tsconfig: "./configs/web.json" }),
      "packages/cfg/tsconfig.json": '{"compilerOptions":{"strict":false}}',
      "packages/cfg/configs/web.json": '{"extends":"./shared.json","compilerOptions":{"target":"es2020"}}',
      "packages/cfg/configs/shared.json":
        '{"compilerOptions":{"noImplicitAny":true,"baseUrl":"."},"include":["../lib"]}',
      "packages/cfg/lib/x.ts": "",
    },
    links: { "node_modules/@acme/cfg": "packages/cfg" },
  },
  "root tsconfig.json fallback, unscoped name, extends array": {
    config: "app/tsconfig.json",
    files: {
      "package.json": '{"name":"root","workspaces":{"packages":["libs/*","app"]}}',
      "app/package.json": '{"name":"app","dependencies":{"cfg-pkg":"1.0.0"}}',
      "app/tsconfig.json": `{"extends":["./local.json","cfg-pkg"],"include":["${CD}/src"]}`,
      "app/local.json": '{"compilerOptions":{"module":"esnext","strict":false}}',
      "app/src/a.ts": "",
      "libs/cfg-pkg/package.json": '{"name":"cfg-pkg","version":"1.0.0"}',
      "libs/cfg-pkg/tsconfig.json": '{"compilerOptions":{"strict":true,"lib":["es2022"]},"exclude":["node_modules"]}',
    },
    links: { "node_modules/cfg-pkg": "libs/cfg-pkg" },
  },
  "package file without include inherits files and exclude relative to the package": {
    config: "app/tsconfig.json",
    files: {
      "package.json": pkgs.root,
      "app/package.json": '{"name":"app","devDependencies":{"@acme/cfg":"workspace:*"}}',
      "app/tsconfig.json": '{"extends":"@acme/cfg/base.json"}',
      "app/a.ts": "",
      "packages/cfg/package.json": pkgs.cfg(),
      "packages/cfg/base.json": '{"files":["./f.ts"],"include":["./g/**/*"],"exclude":["./g/no"]}',
      "packages/cfg/f.ts": "",
      "packages/cfg/g/h.ts": "",
      "packages/cfg/g/no/i.ts": "",
    },
    links: { "app/node_modules/@acme/cfg": "packages/cfg" },
  },
  "tech-interview-handbook layout: workspace:0.0.0 with pnpm-workspace.yaml and a relative base chain": {
    config: "apps/portal/tsconfig.json",
    files: {
      "package.json": '{"name":"tih","private":true,"workspaces":["packages/*","apps/*"]}',
      "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
      "apps/portal/package.json":
        '{"name":"@tih/portal","version":"0.0.0","devDependencies":{"@tih/tsconfig":"workspace:0.0.0"}}',
      "apps/portal/tsconfig.json":
        '{"exclude":["node_modules"],"extends":"@tih/tsconfig/nextjs.json","compilerOptions":{"rootDir":"src","outDir":"dist","baseUrl":"./src","paths":{"~/*":["*"]}},"include":["src","next-env.d.ts"]}',
      "apps/portal/src/a.ts": "",
      "apps/portal/next-env.d.ts": "",
      "packages/tsconfig/package.json": '{"name":"@tih/tsconfig","version":"0.0.0","private":true}',
      "packages/tsconfig/base.json":
        '{"compilerOptions":{"strict":true,"moduleResolution":"node","skipLibCheck":true},"exclude":["node_modules"]}',
      "packages/tsconfig/nextjs.json":
        '{"extends":"./base.json","compilerOptions":{"allowJs":true,"jsx":"preserve","module":"esnext","target":"es5","lib":["dom","esnext"]},"include":["next-env.d.ts","**/*.ts","**/*.tsx"]}',
    },
    links: { "apps/portal/node_modules/@tih/tsconfig": "packages/tsconfig" },
  },
};

describe("workspace extends against TypeScript 5.9.3 getParsedCommandLineOfConfigFile", () => {
  it("runs against the pinned TypeScript", () => {
    expect(ts.version).toBe("5.9.3");
  });

  for (const [name, fx] of Object.entries(accepted)) {
    it(`agrees on options and file names, and is complete: ${name}`, () => {
      const want = oracle(fx);
      const got = ours(fx);
      expect(want.errors).toBe(0);
      expect(want.fileNames.length).toBeGreaterThan(0);
      expect(got.c.partialReasons).toEqual([]);
      expect(got.c.partial).toBe(false);
      expect(got.options).toEqual(want.options);
      expect(got.fileNames).toEqual(want.fileNames);
    });
  }

  const refused: Record<string, (fx: Fixture) => Fixture> = {
    "duplicate package name": (fx) => ({ ...fx, files: { ...fx.files, "tools/x/package.json": pkgs.cfg() } }),
    "exports map": (fx) => ({
      ...fx,
      files: { ...fx.files, "packages/cfg/package.json": pkgs.cfg({ exports: { "./base.json": "./base.json" } }) },
    }),
    "name mismatch": (fx) => ({
      ...fx,
      files: { ...fx.files, "apps/web/tsconfig.json": '{"extends":"@acme/config/base.json"}' },
    }),
    "case typo": (fx) => ({
      ...fx,
      files: { ...fx.files, "apps/web/tsconfig.json": '{"extends":"@Acme/cfg/base.json"}' },
    }),
    "missing workspace link": (fx) => ({
      ...fx,
      files: { ...fx.files, "apps/web/package.json": '{"name":"web"}' },
    }),
    "version unsatisfied under a workspaces glob": (fx) => ({
      ...fx,
      files: {
        ...fx.files,
        "package.json": '{"name":"root","workspaces":["packages/*"]}',
        "apps/web/package.json": '{"name":"web","dependencies":{"@acme/cfg":"^2.0.0"}}',
      },
    }),
    "package extends inside the base": (fx) => ({
      ...fx,
      files: { ...fx.files, "packages/cfg/base.json": '{"extends":"@tsconfig/node20/tsconfig.json"}' },
    }),
  };
  const baseFx = accepted["pnpm-style workspace:* with subpath and configDir"] as Fixture;
  for (const [name, mutate] of Object.entries(refused)) {
    it(`stays partial with today's reason: ${name}`, () => {
      const fx = mutate(baseFx);
      const got = ours(fx);
      expect(got.c.partial).toBe(true);
      expect(got.c.partialReasons.length).toBeGreaterThan(0);
      expect(got.c.partialReasons.every((r) => r.startsWith("extends-not-relative:"))).toBe(true);
    });
  }

  it("refuses an absolute tsconfig field, which TypeScript reads from the file system root, not the package", () => {
    const fx: Fixture = {
      config: "apps/web/tsconfig.json",
      files: {
        "package.json": pkgs.root,
        "apps/web/package.json": '{"name":"web","dependencies":{"@acme/cfg":"workspace:*"}}',
        "apps/web/tsconfig.json": '{"extends":"@acme/cfg","include":["src"]}',
        "apps/web/src/a.ts": "",
        "packages/cfg/package.json": pkgs.cfg({ tsconfig: "/base.json" }),
        "packages/cfg/base.json": '{"compilerOptions":{"strict":true}}',
      },
      links: { "apps/web/node_modules/@acme/cfg": "packages/cfg" },
    };
    const want = oracle(fx);
    const got = ours(fx);
    expect((want.options as Record<string, unknown>).strict).toBeUndefined();
    expect(got.c.partial).toBe(true);
    expect((got.options as Record<string, unknown>).strict).toBeUndefined();
  });
});

describe("workspace:<exact version> against TypeScript, refusals", () => {
  const tih = accepted[
    "tech-interview-handbook layout: workspace:0.0.0 with pnpm-workspace.yaml and a relative base chain"
  ] as Fixture;
  const reason = "extends-not-relative:@tih/tsconfig/nextjs.json";
  const refused: Record<string, Record<string, string>> = {
    "version mismatch": { "packages/tsconfig/package.json": '{"name":"@tih/tsconfig","version":"0.0.1"}' },
    "version missing": { "packages/tsconfig/package.json": '{"name":"@tih/tsconfig"}' },
    "caret range": {
      "apps/portal/package.json": '{"name":"@tih/portal","devDependencies":{"@tih/tsconfig":"workspace:^0.0.0"}}',
    },
    "tilde range": {
      "apps/portal/package.json": '{"name":"@tih/portal","devDependencies":{"@tih/tsconfig":"workspace:~"}}',
    },
    "root workspaces not covering the directory": {
      "package.json": '{"name":"tih","workspaces":["apps/*"]}',
    },
    "exports map": {
      "packages/tsconfig/package.json":
        '{"name":"@tih/tsconfig","version":"0.0.0","exports":{"./nextjs.json":"./nextjs.json"}}',
    },
    "cycle in the base chain": { "packages/tsconfig/base.json": '{"extends":"./nextjs.json"}' },
  };
  for (const [name, files] of Object.entries(refused)) {
    it(`stays partial with today's reason: ${name}`, () => {
      const got = ours({ ...tih, files: { ...tih.files, ...files } });
      expect(got.c.partial).toBe(true);
      expect(got.c.partialReasons).toEqual([reason]);
    });
  }
});
