import { describe, expect, it } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { createSnapshotVfs } from "./host";
import { MAX_CONFIGS, planProjects } from "./projects";

const plan = (files: Record<string, string>) => planProjects(createSnapshotVfs(snapshotOf(files), loadLibFiles()));

describe("planProjects", () => {
  it("assigns each file to the deepest config that lists it and the rest to the inferred project", () => {
    const p = plan({
      "tsconfig.json": '{"include":["src","pkg"]}',
      "src/a.ts": "",
      "pkg/tsconfig.json": '{"include":["lib"]}',
      "pkg/lib/b.ts": "",
      "pkg/other/c.ts": "",
      "scripts/d.ts": "",
    });
    expect(p.configs.map((c) => c.path)).toEqual(["pkg/tsconfig.json", "tsconfig.json"]);
    expect(p.owner.get("src/a.ts")).toBe("tsconfig.json");
    expect(p.owner.get("pkg/lib/b.ts")).toBe("pkg/tsconfig.json");
    expect(p.owner.get("pkg/other/c.ts")).toBe("tsconfig.json");
    expect(p.inferred).toEqual(["scripts/d.ts"]);
    expect(p.inferredOptions.allowJs).toBe(true);
  });

  it("follows a relative extends and merges its options and include", () => {
    const p = plan({
      "base/tsconfig.base.json": '{"compilerOptions":{"strict":true,"target":"ES2020"}}',
      "app/tsconfig.json":
        '{"extends":"../base/tsconfig.base.json","compilerOptions":{"target":"ES2022"},"include":["src"]}',
      "app/src/a.ts": "",
    });
    const c = p.configs[0];
    expect(c?.options.strict).toBe(true);
    expect(c?.options.target).toBe(9); // ES2022
    expect(c?.partial).toBe(false);
    expect(c?.rootNames).toEqual(["/app/src/a.ts"]);
  });

  it("marks a package extends partial and does not resolve it", () => {
    const c = plan({ "tsconfig.json": '{"extends":"@tsconfig/node20/tsconfig.json","include":["."]}', "a.ts": "" })
      .configs[0];
    expect(c?.partial).toBe(true);
    expect(c?.partialReasons).toEqual(["extends-not-relative:@tsconfig/node20/tsconfig.json"]);
    expect(c?.rootNames).toEqual(["/a.ts"]);
  });

  it("marks a missing relative extends partial", () => {
    const c = plan({ "tsconfig.json": '{"extends":"./nope.json"}', "a.ts": "" }).configs[0];
    expect(c?.partial).toBe(true);
    expect(c?.partialReasons.length).toBeGreaterThan(0);
  });

  it("discovers referenced configs with any name and resolves references to sources", () => {
    const p = plan({
      "tsconfig.json":
        '{"files":[],"references":[{"path":"./core"},{"path":"./app/tsconfig.app.json"},{"path":"./gone"}]}',
      "core/tsconfig.json": '{"compilerOptions":{"composite":true},"include":["src"]}',
      "core/src/x.ts": "export const x = 1;",
      "app/tsconfig.app.json": '{"include":["src"]}',
      "app/src/y.ts": 'import { x } from "../../core/src/x";',
    });
    expect(p.configs.map((c) => c.path)).toEqual(["app/tsconfig.app.json", "core/tsconfig.json", "tsconfig.json"]);
    expect(p.owner.get("core/src/x.ts")).toBe("core/tsconfig.json");
    expect(p.owner.get("app/src/y.ts")).toBe("app/tsconfig.app.json");
    const root = p.configs.find((c) => c.path === "tsconfig.json");
    expect(root?.partial).toBe(true);
    expect(root?.partialReasons).toEqual(["reference-missing:/gone"]);
    expect(p.inferred).toEqual([]);
  });

  it("uses jsconfig.json defaults (allowJs) and lets tsconfig.json win in the same directory", () => {
    const js = plan({ "jsconfig.json": "{}", "a.js": "export const a = 1;" });
    expect(js.configs[0]?.kind).toBe("jsconfig");
    expect(js.owner.get("a.js")).toBe("jsconfig.json");
    const both = plan({ "tsconfig.json": "{}", "jsconfig.json": "{}", "a.ts": "" });
    expect(both.configs.map((c) => c.path)).toEqual(["tsconfig.json"]);
  });

  it("treats a syntax error in a config as partial and owning nothing", () => {
    const p = plan({ "tsconfig.json": "{ not json", "a.ts": "" });
    expect(p.configs[0]?.partial).toBe(true);
    expect(p.inferred).toEqual(["a.ts"]);
  });

  it("overwrites types, typeRoots and plugins from the repository", () => {
    const c = plan({
      "tsconfig.json":
        '{"compilerOptions":{"types":["node"],"typeRoots":["../../x","/etc"],"plugins":[{"name":"evil"}]}}',
      "a.ts": "",
    }).configs[0];
    expect(c?.options.types).toEqual([]);
    expect(c?.options.typeRoots).toEqual([]);
    expect(c?.options.plugins).toBeUndefined();
  });
});

describe("limits", () => {
  it("marks a config partial with pattern-limit when its include is too long", () => {
    const c = plan({ "tsconfig.json": JSON.stringify({ include: ["a".repeat(2000)] }), "a.ts": "" }).configs[0];
    expect(c?.partial).toBe(true);
    expect(c?.partialReasons).toContain("pattern-limit");
    expect(c?.rootNames).toEqual([]);
  });
  it("parses at most MAX_CONFIGS configs and counts the rest", () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < MAX_CONFIGS + 5; i++) files[`p${i}/tsconfig.json`] = "{}";
    const p = plan(files);
    expect(p.configs).toHaveLength(MAX_CONFIGS);
    expect(p.configsDropped).toBe(5);
  });
});

describe("spec bounds before TypeScript compiles them", () => {
  const chain = (n: number, tail: string) => `${"**/".repeat(n)}${tail}`;
  const spaced = (n: number, tail: string) => `${Array.from({ length: n }, (_, i) => `d${i}`).join("/**/")}/**/${tail}`;
  it("collapses adjacent ** without changing meaning: 20 of them parse instantly and the config is not partial", () => {
    const t = performance.now();
    const c = plan({
      "tsconfig.json": JSON.stringify({ include: [chain(20, "nomatch.ts"), "**/*.ts"], exclude: [chain(20, "zz")] }),
      "a.ts": "",
    }).configs[0];
    expect(performance.now() - t).toBeLessThan(100);
    expect(c?.partialReasons).toEqual([]);
    expect(c?.rootNames).toEqual(["/a.ts"]);
  });
  it("refuses an include or exclude with more than 3 ** (20 separated ones) in under 100 ms, partial and owning nothing", () => {
    for (const cfg of [
      { include: [spaced(20, "nomatch.ts")], exclude: [spaced(20, "zz")] },
      { include: ["**/*.ts"], exclude: [spaced(20, "zz")] },
      { include: ["a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b"] },
    ]) {
      const t = performance.now();
      const c = plan({ "tsconfig.json": JSON.stringify(cfg), "a.ts": "" }).configs[0];
      expect(performance.now() - t).toBeLessThan(100);
      expect(c?.partialReasons).toContain("pattern-limit");
      expect(c?.rootNames).toEqual([]);
    }
  });
  it("refuses the same specs when they sit in a relative base config", () => {
    const t = performance.now();
    const p = plan({
      "base.json": JSON.stringify({ include: [spaced(20, "nomatch.ts")] }),
      "mid.json": '{"extends":"./base.json"}',
      "tsconfig.json": '{"extends":"./mid"}',
      "a.ts": "",
    });
    expect(performance.now() - t).toBeLessThan(100);
    expect(p.configs[0]?.partialReasons).toContain("pattern-limit");
    expect(p.inferred).toEqual(["a.ts"]);
  });
  it("stops discovering configs when asked to", () => {
    const files = { "a/tsconfig.json": "{}", "b/tsconfig.json": "{}" };
    const p = planProjects(createSnapshotVfs(snapshotOf(files), loadLibFiles()), undefined, () => true);
    expect(p.configs).toEqual([]);
  });
});
