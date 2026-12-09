import { describe, expect, it, vi } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { createSnapshotVfs } from "./host";
import {
  MAX_CONFIG_BYTES,
  MAX_CONFIGS,
  MAX_PACKAGE_JSON_BYTES,
  MAX_PACKAGE_JSON_TOTAL,
  MAX_PACKAGE_JSONS,
  planProjects,
} from "./projects";

// CIB-38: these cases are deterministic CPU work (full TS builds, config-parse budgets): ~0.3-1.7 s idle, but a 5 s default is
// tripped when the whole extension suite runs in parallel under CPU load. A larger budget fixes the flake without changing any
// assertion (same 60 s convention as offscreenMain.test.ts / extract.test.ts; tierAOracle.test.ts already sets its own).
vi.setConfig({ testTimeout: 60_000 });

const plan = (files: Record<string, string>) => planProjects(createSnapshotVfs(snapshotOf(files), loadLibFiles()));

/**
 * Plan while recording what crosses the planner's two seams, so a bound is asserted as an operation count rather than elapsed time:
 * `matched` is every spec list handed to the indexer's glob matcher (`matchPrefix` / `readDirectory`), `reads` counts config reads.
 */
const planSpied = (files: Record<string, string>) => {
  const vfs = createSnapshotVfs(snapshotOf(files), loadLibFiles());
  const matched: string[][] = [];
  const reads = new Map<string, number>();
  let hasCalls = 0;
  let readBytes = 0;
  const p = planProjects({
    ...vfs,
    has: (key) => {
      hasCalls++;
      return vfs.has(key);
    },
    readText: (key) => {
      reads.set(key, (reads.get(key) ?? 0) + 1);
      const text = vfs.readText(key);
      readBytes += text?.length ?? 0;
      return text;
    },
    matchPrefix: (rootDir, extensions, specs) => {
      matched.push([...specs]);
      return vfs.matchPrefix(rootDir, extensions, specs);
    },
    parseHost: {
      ...vfs.parseHost,
      readDirectory: (rootDir, extensions, excludes, includes, depth) => {
        if (includes !== undefined && includes.length > 0) matched.push([...includes]);
        return vfs.parseHost.readDirectory(rootDir, extensions, excludes, includes, depth);
      },
    },
  });
  return { p, matched, reads, hasCalls: () => hasCalls, readBytes: () => readBytes };
};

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
  it("collapses adjacent ** without changing meaning: 20 of them reach the matcher as one and the config is not partial", () => {
    // The time bound was a proxy for "the matcher never sees the 20-deep spec"; assert the specs it is actually handed.
    const { p, matched } = planSpied({
      "tsconfig.json": JSON.stringify({ include: [chain(20, "nomatch.ts"), "**/*.ts"], exclude: [chain(20, "zz")] }),
      "a.ts": "",
    });
    const c = p.configs[0];
    expect([...new Set(matched.flat())].sort()).toEqual(["**/*.ts", "**/nomatch.ts", "**/zz"]);
    expect(c?.partialReasons).toEqual([]);
    expect(c?.rootNames).toEqual(["/a.ts"]);
  });
  it("refuses an include or exclude with more than 3 ** (20 separated ones) before any matching, partial and owning nothing", () => {
    for (const cfg of [
      { include: [spaced(20, "nomatch.ts")], exclude: [spaced(20, "zz")] },
      { include: ["**/*.ts"], exclude: [spaced(20, "zz")] },
      { include: ["a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b"] },
    ]) {
      // The time bound was a proxy for "the refused spec never reaches the matcher": nothing may be handed to it.
      const { p, matched } = planSpied({ "tsconfig.json": JSON.stringify(cfg), "a.ts": "" });
      const c = p.configs[0];
      expect(matched).toEqual([]);
      expect(c?.partialReasons).toContain("pattern-limit");
      expect(c?.rootNames).toEqual([]);
    }
  });
  it("refuses the same specs when they sit in a relative base config", () => {
    const { p, matched } = planSpied({
      "base.json": JSON.stringify({ include: [spaced(20, "nomatch.ts")] }),
      "mid.json": '{"extends":"./base.json"}',
      "tsconfig.json": '{"extends":"./mid"}',
      "a.ts": "",
    });
    expect(matched).toEqual([]);
    expect(p.configs[0]?.partialReasons).toContain("pattern-limit");
    expect(p.inferred).toEqual(["a.ts"]);
  });
  it("stops discovering configs when asked to", () => {
    const files = { "a/tsconfig.json": "{}", "b/tsconfig.json": "{}" };
    const p = planProjects(createSnapshotVfs(snapshotOf(files), loadLibFiles()), undefined, () => true);
    expect(p.configs).toEqual([]);
  });
});

describe("extends graph safety", () => {
  const spaced = (n: number) => `${Array.from({ length: n }, (_, i) => `d${i}`).join("/**/")}/**/x.ts`;
  it("checks base specs in RAW form: 5 adjacent ** in a base are refused even though the child form would collapse", () => {
    const p = plan({
      "base.json": JSON.stringify({ include: ["**/**/**/**/**/x.ts"] }),
      "tsconfig.json": '{"extends":"./base.json"}',
      "a.ts": "",
    });
    expect(p.configs[0]?.partialReasons).toContain("pattern-limit");
    expect(p.inferred).toEqual(["a.ts"]);
    expect(
      plan({ "base.json": JSON.stringify({ exclude: [spaced(5)] }), "tsconfig.json": '{"extends":"./base.json"}' })
        .configs[0]?.partialReasons,
    ).toContain("pattern-limit");
  });
  it("accepts a base with bounded raw specs", () => {
    const c = plan({
      "base.json": '{"include":["**/*.ts"]}',
      "tsconfig.json": '{"extends":"./base.json"}',
      "a.ts": "",
    }).configs[0];
    expect(c?.partialReasons).toEqual([]);
    expect(c?.rootNames).toEqual(["/a.ts"]);
  });
  it("resolves .. like a path normaliser and accepts a base found through it", () => {
    const c = plan({
      "base.json": '{"compilerOptions":{"strict":true}}',
      "x/y/tsconfig.json": '{"extends":"../../base"}',
      "x/y/a.ts": "",
    }).configs[0];
    expect(c?.partialReasons).toEqual([]);
    expect(c?.options.strict).toBe(true);
  });
  it("refuses an extends that cannot be resolved inside the snapshot, climbs above the root, or is unparseable", () => {
    for (const files of [
      { "tsconfig.json": '{"extends":"./nope"}' },
      { "tsconfig.json": '{"extends":"../../etc/x.json"}' },
      { "d/tsconfig.json": '{"extends":"../../x.json"}', "x.json": "{}" },
      { "base.json": "{ not json", "tsconfig.json": '{"extends":"./base.json"}' },
    ]) {
      const c = plan({ ...files, "a.ts": "" }).configs.at(-1);
      expect(c?.partialReasons).toContain("extends-refused");
      expect(c?.rootNames).toEqual([]);
    }
  });
  it("refuses a base graph reachable by more than one path (diamond) instead of walking 3^7 paths", () => {
    const sides = ["a", "b", "c"];
    const files: Record<string, string> = {
      "tsconfig.json": JSON.stringify({ extends: sides.map((x) => `./l0${x}`) }),
      "a.ts": "",
    };
    for (let i = 0; i < 7; i++)
      for (const side of sides)
        files[`l${i}${side}.json`] = JSON.stringify(i === 6 ? {} : { extends: sides.map((x) => `./l${i + 1}${x}`) });
    const { p, hasCalls } = planSpied(files);
    const c = p.configs[0];
    // The time bound was a proxy for "the walk does not revisit a shared base": a revisit costs extra snapshot lookups (130 here
    // without the seen-set, 22 with it), so bound the lookups instead.
    expect(hasCalls()).toBeLessThan(40);
    expect(c?.partialReasons).toContain("extends-refused");
    expect(c?.rootNames).toEqual([]);
  });
  it("refuses an extends cycle that includes the config itself", () => {
    const c = plan({ "tsconfig.json": '{"extends":"./b.json"}', "b.json": '{"extends":"./tsconfig.json"}', "a.ts": "" })
      .configs[0];
    expect(c?.partialReasons).toContain("extends-refused");
  });
  it("accepts a plain chain and shares one parse of a base between configs", () => {
    const p = plan({
      "base.json": '{"compilerOptions":{"strict":true}}',
      "a/tsconfig.json": '{"extends":"../base.json"}',
      "b/tsconfig.json": '{"extends":"../base.json"}',
    });
    expect(p.configs.map((c) => c.partialReasons)).toEqual([[], []]);
    expect(p.configs.every((c) => c.options.strict === true)).toBe(true);
  });
  it("treats a bare . or .. extends like a package specifier (stripped, partial), not as a path", () => {
    for (const spec of [".", ".."]) {
      const c = plan({ "d/tsconfig.json": JSON.stringify({ extends: spec }), "tsconfig.json": "{}" }).configs.find(
        (x) => x.path === "d/tsconfig.json",
      );
      expect(c?.partialReasons).toEqual([`extends-not-relative:${spec}`]);
    }
  });
  it("refuses a too-long extends list and a graph with more than the node cap", () => {
    const list = Array.from({ length: 9 }, (_, i) => `./b${i}.json`);
    const files: Record<string, string> = { "tsconfig.json": JSON.stringify({ extends: list }), "a.ts": "" };
    for (let i = 0; i < 9; i++) files[`b${i}.json`] = "{}";
    expect(plan(files).configs[0]?.partialReasons).toContain("extends-refused");
    const wide: Record<string, string> = {
      "tsconfig.json": JSON.stringify({ extends: Array.from({ length: 8 }, (_, i) => `./m${i}.json`) }),
      "a.ts": "",
    };
    for (let i = 0; i < 8; i++) {
      wide[`m${i}.json`] = JSON.stringify({ extends: Array.from({ length: 8 }, (_, j) => `./m${i}_${j}.json`) });
      for (let j = 0; j < 8; j++) wide[`m${i}_${j}.json`] = "{}";
    }
    expect(plan(wide).configs[0]?.partialReasons).toContain("extends-refused");
  });
});

describe("per-segment wildcards and base extends the walker cannot follow", () => {
  const star = "*a*a*a*a*a*a*a*a*b";
  const long = "a".repeat(1000);
  it("refuses many wildcards in ONE segment (catastrophic regex) before any matching, in the config and in a base", () => {
    for (const files of [
      { "tsconfig.json": JSON.stringify({ include: [long], exclude: [star] }), "a.ts": "" },
      {
        "base.json": JSON.stringify({ include: [long], exclude: [star] }),
        "tsconfig.json": '{"extends":"./base.json"}',
        "a.ts": "",
      },
      {
        "base.json": JSON.stringify({ exclude: [star] }),
        "tsconfig.json": '{"extends":"./base.json","include":["**/*.ts"]}',
        "a.ts": "",
      },
    ]) {
      const { p, matched } = planSpied(files);
      const c = p.configs[0];
      expect(matched).toEqual([]);
      expect(c?.partialReasons).toContain("pattern-limit");
      expect(c?.rootNames).toEqual([]);
    }
  });
  it("still accepts ordinary wildcards", () => {
    const c = plan({
      "tsconfig.json": '{"include":["src/**/*.ts","*.d.ts"],"exclude":["**/*.test.ts"]}',
      "src/a.ts": "",
    }).configs[0];
    expect(c?.partialReasons).toEqual([]);
    expect(c?.rootNames).toEqual(["/src/a.ts"]);
  });
  it("refuses a base whose own extends is a package, a bare dot or not a string", () => {
    for (const ext of ['"@tsconfig/node20"', '"."', '".."', '["./ok.json", 5]']) {
      const c = plan({
        "ok.json": "{}",
        "base.json": `{"extends":${ext}}`,
        "tsconfig.json": '{"extends":"./base.json"}',
        "a.ts": "",
      }).configs[0];
      expect(c?.partialReasons).toContain("extends-refused");
      expect(c?.rootNames).toEqual([]);
    }
  });
});

describe("file selection semantics and config parse budget", () => {
  const roots = (files: Record<string, string>) => plan(files).configs[0]?.rootNames;
  const leaf = `{"k":[${"1,".repeat(200000)}1]}`; // about 400 KB

  it("lets the LAST entry of an extends array win for include (and stays per-field)", () => {
    expect(
      roots({
        "b1.json": '{"include":["x"]}',
        "b2.json": '{"include":["y"],"exclude":["y/skip"]}',
        "tsconfig.json": '{"extends":["./b1.json","./b2.json"]}',
        "x/a.ts": "",
        "y/b.ts": "",
        "y/skip/c.ts": "",
      }),
    ).toEqual(["/y/b.ts"]);
  });
  it("applies a child's own value over any base", () => {
    expect(
      roots({
        "b.json": '{"include":["x"]}',
        "tsconfig.json": '{"extends":"./b.json","include":["y"]}',
        "x/a.ts": "",
        "y/b.ts": "",
      }),
    ).toEqual(["/y/b.ts"]);
  });
  it("drops f.d.ts when f.ts exists, and e.js when e.ts exists (allowJs); keeps lone declaration and js files", () => {
    const files = { "f.ts": "", "f.d.ts": "", "g.d.ts": "", "e.ts": "", "e.js": "", "h.js": "" };
    expect(roots({ "tsconfig.json": '{"compilerOptions":{"allowJs":true}}', ...files })).toEqual([
      "/e.ts",
      "/f.ts",
      "/g.d.ts",
      "/h.js",
    ]);
    expect(roots({ "tsconfig.json": "{}", ...files })).toEqual(["/e.ts", "/f.ts", "/g.d.ts"]);
    expect(
      roots({
        "tsconfig.json": '{"compilerOptions":{"allowJs":true}}',
        "m.mts": "",
        "m.mjs": "",
        "c.cts": "",
        "c.d.cts": "",
      }),
    ).toEqual(["/c.cts", "/m.mts"]);
  });
  it("lets a wildcard-ending exclude cover subdirectories", () => {
    const files = { "src/a.ts": "", "src/sub/z.ts": "", "other/o.ts": "" };
    expect(roots({ "tsconfig.json": '{"exclude":["src/*"]}', ...files })).toEqual(["/other/o.ts"]);
    expect(roots({ "tsconfig.json": '{"exclude":["*"]}', ...files })).toEqual([]);
    expect(roots({ "tsconfig.json": '{"exclude":["src"]}', ...files })).toEqual(["/other/o.ts"]);
  });
  it("refuses a base whose files list is over the cap with files-limit", () => {
    const files = Array.from({ length: 50_001 }, (_, i) => `f${i}.ts`);
    const c = plan({ "base.json": JSON.stringify({ files }), "tsconfig.json": '{"extends":"./base.json"}', "a.ts": "" })
      .configs[0];
    expect(c?.partialReasons).toContain("files-limit");
  });
  it("parses each base once per plan: configs sharing the same big bases are not refused", () => {
    const bases = 5;
    const uses = 4; // configs extending every base
    // The budget counts text length, so a long string value is as heavy for it as any structure but costs the parser almost nothing.
    // Sized by the budget itself: all bases counted once fit (with slack), counted once per use they would be refused.
    const baseBytes = Math.floor(MAX_CONFIG_BYTES / bases) - 1024;
    const big = `{"k":"${"x".repeat(baseBytes - 8)}"}`;
    expect(big.length).toBe(baseBytes);
    expect(bases * big.length).toBeLessThanOrEqual(MAX_CONFIG_BYTES);
    expect(bases * big.length * uses).toBeGreaterThan(MAX_CONFIG_BYTES);
    const files: Record<string, string> = { "a.ts": "" };
    const leaves = Array.from({ length: bases }, (_, i) => `../l${i}.json`);
    for (let i = 0; i < bases; i++) files[`l${i}.json`] = big;
    for (let c = 0; c < uses; c++) files[`c${c}/tsconfig.json`] = JSON.stringify({ extends: leaves });
    // Count config reads at the planner's own seam: it reads a config's text only to JSON-parse it, so reads are parses.
    const vfs = createSnapshotVfs(snapshotOf(files), loadLibFiles());
    const reads = new Map<string, number>();
    const p = planProjects({
      ...vfs,
      readText: (key) => {
        reads.set(key, (reads.get(key) ?? 0) + 1);
        return vfs.readText(key);
      },
    });
    // Deterministic: each shared base is parsed exactly once (4 times without the per-plan cache), which also keeps the
    // byte budget (5 bases of about 400 KB, counted once) from being spent.
    for (let i = 0; i < bases; i++) expect(reads.get(`l${i}.json`)).toBe(1);
    expect(p.configs.every((c) => !c.partialReasons.includes("config-bytes-limit"))).toBe(true);
  });
  it("stops parsing past the byte budget: wide distinct bases are refused once the budget is spent", () => {
    const files: Record<string, string> = { "a.ts": "" };
    for (let c = 0; c < 4; c++) {
      const mids = ["a", "b"].map((m) => `./m${c}${m}.json`);
      files[`c${c}/tsconfig.json`] = JSON.stringify({ extends: mids });
      for (const m of ["a", "b"]) {
        const ls = Array.from({ length: 5 }, (_, i) => `./leaf${c}${m}${i}.json`);
        files[`c${c}/m${c}${m}.json`] = JSON.stringify({ extends: ls });
        for (let i = 0; i < 5; i++) files[`c${c}/leaf${c}${m}${i}.json`] = leaf;
      }
    }
    // The time bound was a proxy for "no config text is read once the budget is spent": bound the bytes actually read.
    const { p, readBytes } = planSpied(files);
    const totalBytes = Object.entries(files).reduce((n, [k, v]) => n + (k.endsWith(".json") ? v.length : 0), 0);
    expect(totalBytes).toBeGreaterThan(MAX_CONFIG_BYTES * 2);
    expect(readBytes()).toBeLessThanOrEqual(MAX_CONFIG_BYTES + leaf.length);
    expect(p.configs.some((c) => c.partialReasons.includes("config-bytes-limit"))).toBe(true);
    expect(
      p.configs.filter((c) => c.partialReasons.includes("config-bytes-limit")).every((c) => c.rootNames.length === 0),
    ).toBe(true);
  });
});

const CD = "$" + "{configDir}";

describe("configDir in files/include/exclude", () => {
  it("anchors a leading configDir in the config's own include at the config's directory", () => {
    const c = plan({
      "app/tsconfig.json": `{"include":["${CD}/src"]}`,
      "app/src/a.ts": "",
      "app/lib/b.ts": "",
    }).configs[0];
    expect(c?.rootNames).toEqual(["/app/src/a.ts"]);
  });

  it("anchors configDir of an inherited include at the extending config, not at the base", () => {
    const c = plan({
      "shared/base.json": `{"include":["${CD}/src"],"exclude":["${CD}/src/skip"]}`,
      "app/tsconfig.json": '{"extends":"../shared/base.json"}',
      "app/src/a.ts": "",
      "app/src/skip/c.ts": "",
      "shared/src/z.ts": "",
    }).configs.find((x) => x.path === "app/tsconfig.json");
    expect(c?.rootNames).toEqual(["/app/src/a.ts"]);
  });

  it("keeps a non-template spec of the same inherited list relative to the base", () => {
    const c = plan({
      "shared/base.json": `{"include":["${CD}/src","./lib"]}`,
      "app/tsconfig.json": '{"extends":"../shared/base.json"}',
      "app/src/a.ts": "",
      "shared/lib/l.ts": "",
      "app/lib/n.ts": "",
    }).configs.find((x) => x.path === "app/tsconfig.json");
    expect([...(c?.rootNames ?? [])].sort()).toEqual(["/app/src/a.ts", "/shared/lib/l.ts"]);
  });

  it("treats only a leading configDir as the template", () => {
    const c = plan({
      "tsconfig.json": `{"include":["src/${CD}"]}`,
      "src/a.ts": "",
    }).configs[0];
    expect(c?.rootNames).toEqual([]);
  });
});

describe("workspace package extends", () => {
  const pnpmLike = (over: Record<string, string> = {}): Record<string, string> => ({
    "package.json": '{"name":"root","private":true}',
    "apps/web/package.json": '{"name":"web","dependencies":{"@acme/cfg":"workspace:*"}}',
    "apps/web/tsconfig.json": '{"extends":"@acme/cfg/base.json","include":["src"]}',
    "apps/web/src/a.ts": "export const a = 1;",
    "packages/cfg/package.json": '{"name":"@acme/cfg","version":"1.4.0"}',
    "packages/cfg/base.json": '{"compilerOptions":{"strict":true,"target":"es2020"}}',
    ...over,
  });
  const web = (files: Record<string, string>) => plan(files).configs.find((c) => c.path === "apps/web/tsconfig.json");

  it("resolves a workspace:* dependency to the package file and becomes complete", () => {
    const c = web(pnpmLike());
    expect(c?.partial).toBe(false);
    expect(c?.options.strict).toBe(true);
    expect(c?.options.target).toBe(7); // ES2020
    expect(c?.rootNames).toEqual(["/apps/web/src/a.ts"]);
  });

  it("uses the package.json tsconfig field, then the root tsconfig.json, for a bare package name", () => {
    const field = web(
      pnpmLike({
        "apps/web/tsconfig.json": '{"extends":"@acme/cfg","include":["src"]}',
        "packages/cfg/package.json": '{"name":"@acme/cfg","version":"1.4.0","tsconfig":"./configs/x.json"}',
        "packages/cfg/configs/x.json": '{"compilerOptions":{"strict":true}}',
        "packages/cfg/tsconfig.json": '{"compilerOptions":{"strict":false}}',
      }),
    );
    expect(field?.partial).toBe(false);
    expect(field?.options.strict).toBe(true);
    const root = web(
      pnpmLike({
        "apps/web/tsconfig.json": '{"extends":"@acme/cfg","include":["src"]}',
        "packages/cfg/tsconfig.json": '{"compilerOptions":{"noImplicitAny":true}}',
      }),
    );
    expect(root?.partial).toBe(false);
    expect(root?.options.noImplicitAny).toBe(true);
  });

  it("accepts an npm/yarn workspaces glob only with a declared, satisfied version", () => {
    const npm = (range: string): Record<string, string> => ({
      "package.json": '{"name":"root","workspaces":["packages/*","apps/*"]}',
      "apps/web/package.json": JSON.stringify({ name: "web", devDependencies: { "@acme/cfg": range } }),
      "apps/web/tsconfig.json": '{"extends":"@acme/cfg/base.json"}',
      "apps/web/a.ts": "",
      "packages/cfg/package.json": '{"name":"@acme/cfg","version":"1.4.0"}',
      "packages/cfg/base.json": '{"compilerOptions":{"strict":true}}',
    });
    for (const ok of ["^1.2.0", "~1.4.0", "1.4.0", "*"]) expect(web(npm(ok))?.partial).toBe(false);
    for (const bad of ["^2.0.0", "~1.3.0", "1.3.9", "latest", ">=1.0.0 <2"]) expect(web(npm(bad))?.partial).toBe(true);
  });

  it("keeps today's partial result for every refusal", () => {
    const refusals: Record<string, Record<string, string>> = {
      duplicateName: pnpmLike({ "other/package.json": '{"name":"@acme/cfg"}' }),
      exportsMap: pnpmLike({
        "packages/cfg/package.json": '{"name":"@acme/cfg","exports":{"./base.json":"./base.json"}}',
      }),
      // the link is declared for the typo'd name, so only the name lookup can refuse
      nameMismatch: pnpmLike({
        "apps/web/tsconfig.json": '{"extends":"@acme/config/base.json"}',
        "apps/web/package.json": '{"name":"web","dependencies":{"@acme/config":"workspace:*"}}',
      }),
      // a package that really is named with capitals, linked and declared: only the lower-case rule can refuse
      caseTypo: pnpmLike({
        "apps/web/tsconfig.json": '{"extends":"@Acme/cfg/base.json"}',
        "apps/web/package.json": '{"name":"web","dependencies":{"@Acme/cfg":"workspace:*"}}',
        "packages/cfg/package.json": '{"name":"@Acme/cfg","version":"1.4.0"}',
      }),
      missingLink: pnpmLike({ "apps/web/package.json": '{"name":"web"}' }),
      pnpmYamlOnly: pnpmLike({
        "apps/web/package.json": '{"name":"web"}',
        "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      }),
      workspaceRange: pnpmLike({
        "apps/web/package.json": '{"name":"web","dependencies":{"@acme/cfg":"workspace:^"}}',
      }),
      packageExtendsInBase: pnpmLike({ "packages/cfg/base.json": '{"extends":"@tsconfig/node20/tsconfig.json"}' }),
      noSubpathNoDefault: pnpmLike({ "apps/web/tsconfig.json": '{"extends":"@acme/cfg"}' }),
      subpathWithoutJson: pnpmLike({ "apps/web/tsconfig.json": '{"extends":"@acme/cfg/base"}' }),
    };
    for (const [name, files] of Object.entries(refusals)) {
      const c = web(files);
      expect(c?.partial, name).toBe(true);
      expect(
        c?.partialReasons.some((r) => r.startsWith("extends-not-relative:")),
        name,
      ).toBe(true);
    }
  });

  it("resolves a package entry of an extends array and leaves an unresolved one partial", () => {
    const files = pnpmLike({
      "apps/web/tsconfig.json": '{"extends":["./local.json","@acme/cfg/base.json"],"include":["src"]}',
      "apps/web/local.json": '{"compilerOptions":{"noImplicitAny":true}}',
    });
    const ok = web(files);
    expect(ok?.partial).toBe(false);
    expect(ok?.options.strict).toBe(true);
    expect(ok?.options.noImplicitAny).toBe(true);
    const mixed = web({ ...files, "apps/web/tsconfig.json": '{"extends":["./local.json","@other/x"]}' });
    expect(mixed?.partialReasons).toEqual(["extends-not-relative:@other/x"]);
  });
});

describe("workspace exact-version extends (ADR-0016 section 6.5, tech-interview-handbook layout)", () => {
  const REASON = ["extends-not-relative:@tih/tsconfig/nextjs.json"];
  const tih = (over: Record<string, string | null> = {}): Record<string, string> => {
    const files: Record<string, string | null> = {
      "package.json": '{"name":"tech-interview-handbook","private":true,"workspaces":["packages/*","apps/*"]}',
      "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
      "apps/portal/package.json": JSON.stringify({
        name: "@tih/portal",
        version: "0.0.0",
        devDependencies: { "@tih/tsconfig": "workspace:0.0.0", "@types/node": "^18.0.0" },
      }),
      "apps/portal/tsconfig.json": JSON.stringify({
        exclude: ["node_modules"],
        extends: "@tih/tsconfig/nextjs.json",
        compilerOptions: { rootDir: "src", outDir: "dist", baseUrl: "./src", paths: { "~/*": ["*"] } },
        include: ["src", "next-env.d.ts"],
      }),
      "apps/portal/src/a.ts": "export const a = 1;",
      "apps/portal/next-env.d.ts": "",
      "packages/tsconfig/package.json": '{"name":"@tih/tsconfig","version":"0.0.0","private":true}',
      "packages/tsconfig/base.json":
        '{"compilerOptions":{"strict":true,"moduleResolution":"node"},"exclude":["node_modules"]}',
      "packages/tsconfig/nextjs.json":
        '{"extends":"./base.json","compilerOptions":{"target":"es5","jsx":"preserve","module":"esnext"},"include":["next-env.d.ts","**/*.ts"]}',
      ...over,
    };
    return Object.fromEntries(Object.entries(files).filter((e): e is [string, string] => e[1] !== null));
  };
  const portal = (files: Record<string, string>) =>
    plan(files).configs.find((c) => c.path === "apps/portal/tsconfig.json");
  const withRange = (range: string, extra: Record<string, string | null> = {}) =>
    tih({
      "apps/portal/package.json": JSON.stringify({ name: "@tih/portal", devDependencies: { "@tih/tsconfig": range } }),
      ...extra,
    });

  it("resolves workspace:<exact version> and becomes complete when nothing else is partial", () => {
    const c = portal(tih());
    expect(c?.partialReasons).toEqual([]);
    expect(c?.partial).toBe(false);
    expect(c?.options.strict).toBe(true);
    expect(c?.options.target).toBe(1); // ES5 from nextjs.json
    expect(c?.rootNames).toEqual(["/apps/portal/next-env.d.ts", "/apps/portal/src/a.ts"]);
  });

  it("accepts the exact range from dependencies and optionalDependencies, and with a non-zero version", () => {
    for (const field of ["dependencies", "optionalDependencies"]) {
      const files = tih({
        "apps/portal/package.json": JSON.stringify({
          name: "@tih/portal",
          [field]: { "@tih/tsconfig": "workspace:0.0.0" },
        }),
      });
      expect(portal(files)?.partial, field).toBe(false);
    }
    const v = tih({
      "apps/portal/package.json": '{"name":"@tih/portal","devDependencies":{"@tih/tsconfig":"workspace:12.3.4"}}',
      "packages/tsconfig/package.json": '{"name":"@tih/tsconfig","version":"12.3.4"}',
    });
    expect(portal(v)?.partial).toBe(false);
  });

  it("still accepts workspace:* beside the exact range (every declaration must be proven)", () => {
    const files = tih({
      "apps/portal/package.json":
        '{"name":"@tih/portal","dependencies":{"@tih/tsconfig":"workspace:*"},"devDependencies":{"@tih/tsconfig":"workspace:0.0.0"}}',
    });
    expect(portal(files)?.partial).toBe(false);
  });

  it("stays partial with today's reason for every refusal", () => {
    const refusals: Record<string, Record<string, string>> = {
      versionMismatch: tih({ "packages/tsconfig/package.json": '{"name":"@tih/tsconfig","version":"0.0.1"}' }),
      versionMissing: tih({ "packages/tsconfig/package.json": '{"name":"@tih/tsconfig"}' }),
      versionNotPlain: tih({ "packages/tsconfig/package.json": '{"name":"@tih/tsconfig","version":"0.0.0-beta.1"}' }),
      versionNotString: tih({ "packages/tsconfig/package.json": '{"name":"@tih/tsconfig","version":0}' }),
      duplicateName: tih({ "tools/dup/package.json": '{"name":"@tih/tsconfig","version":"0.0.0"}' }),
      caretRange: withRange("workspace:^0.0.0"),
      tildeRange: withRange("workspace:~0.0.0"),
      bareCaret: withRange("workspace:^"),
      bareTilde: withRange("workspace:~"),
      comparator: withRange("workspace:>=0.0.0"),
      leadingZero: withRange("workspace:00.0.0"),
      differentExactRange: withRange("workspace:0.0.1"),
      plainRangeNotWorkspace: withRange("0.0.0"),
      mixedWithCaret: tih({
        "apps/portal/package.json":
          '{"name":"@tih/portal","dependencies":{"@tih/tsconfig":"workspace:^0.0.0"},"devDependencies":{"@tih/tsconfig":"workspace:0.0.0"}}',
      }),
      noDeclaredLink: tih({ "apps/portal/package.json": '{"name":"@tih/portal","version":"0.0.0"}' }),
      exportsMap: tih({
        "packages/tsconfig/package.json":
          '{"name":"@tih/tsconfig","version":"0.0.0","exports":{"./nextjs.json":"./nextjs.json"}}',
      }),
      typesVersions: tih({
        "packages/tsconfig/package.json": '{"name":"@tih/tsconfig","version":"0.0.0","typesVersions":{"*":{}}}',
      }),
      cycle: tih({ "packages/tsconfig/base.json": '{"extends":"./nextjs.json"}' }),
      selfCycle: tih({ "packages/tsconfig/nextjs.json": '{"extends":"./nextjs.json"}' }),
      packageOutsideSnapshot: tih({
        "packages/tsconfig/package.json": null,
        "packages/tsconfig/base.json": null,
        "packages/tsconfig/nextjs.json": null,
      }),
      extendsTargetMissing: tih({ "packages/tsconfig/nextjs.json": null }),
      rootWorkspacesNotCovering: tih({
        "package.json": '{"name":"tech-interview-handbook","workspaces":["apps/*"]}',
      }),
      rootWorkspacesAbsent: tih({ "package.json": '{"name":"tech-interview-handbook","private":true}' }),
      rootWorkspacesNegation: tih({
        "package.json": '{"name":"tech-interview-handbook","workspaces":["packages/*","apps/*","!packages/tsconfig"]}',
      }),
      packageUnderNodeModules: tih({
        "package.json": '{"name":"tech-interview-handbook","workspaces":["**"]}',
        "packages/tsconfig/package.json": null,
        "packages/tsconfig/base.json": null,
        "packages/tsconfig/nextjs.json": null,
        "node_modules/@tih/tsconfig/package.json": '{"name":"@tih/tsconfig","version":"0.0.0"}',
        "node_modules/@tih/tsconfig/nextjs.json": '{"compilerOptions":{"strict":true}}',
      }),
      anotherPackageJsonUnreadable: tih({ "tools/package.json": "{ not json" }),
    };
    for (const [name, files] of Object.entries(refusals)) {
      const c = portal(files);
      expect(c?.partial, name).toBe(true);
      expect(c?.partialReasons, name).toEqual(REASON);
    }
  });

  it("is complete only if no other partial reason remains", () => {
    const external = tih({ "packages/tsconfig/base.json": '{"extends":"@tsconfig/node20/tsconfig.json"}' });
    expect(portal(external)?.partial).toBe(true);
    expect(portal(external)?.partialReasons).toEqual(REASON);
    const mixed = tih({
      "apps/portal/tsconfig.json": '{"extends":["@tih/tsconfig/nextjs.json","@other/x"],"include":["src"]}',
    });
    expect(portal(mixed)?.partialReasons).toEqual(["extends-not-relative:@other/x", ...REASON]);
    const referenceMissing = tih({
      "apps/portal/tsconfig.json": '{"extends":"@tih/tsconfig/nextjs.json","references":[{"path":"./nope"}]}',
    });
    expect(portal(referenceMissing)?.partialReasons).toEqual(["reference-missing:/apps/portal/nope"]);
  });

  it("refuses a tsconfig field that escapes the package directory", () => {
    for (const field of ["../../apps/portal/other.json", "../x/../../../other.json", "/apps/portal/other.json"]) {
      const c = portal(portalWithField(field));
      expect(c?.partialReasons, field).toEqual(["extends-not-relative:@tih/tsconfig"]);
    }
    expect(portal(portalWithField("./base.json"))?.partial).toBe(false);
  });

  function portalWithField(field: string): Record<string, string> {
    return tih({
      "apps/portal/tsconfig.json": '{"extends":"@tih/tsconfig","include":["src"]}',
      "apps/portal/other.json": '{"compilerOptions":{"strict":true}}',
      "packages/tsconfig/package.json": JSON.stringify({ name: "@tih/tsconfig", version: "0.0.0", tsconfig: field }),
    });
  }
});

describe("workspace extends hardening", () => {
  const base = (over: Record<string, string> = {}): Record<string, string> => ({
    "package.json": '{"name":"root","private":true}',
    "apps/web/package.json": '{"name":"web","dependencies":{"@acme/cfg":"workspace:*"}}',
    "apps/web/tsconfig.json": '{"extends":"@acme/cfg","include":["src"]}',
    "apps/web/src/a.ts": "",
    "packages/cfg/package.json": '{"name":"@acme/cfg","version":"1.4.0","tsconfig":"./configs/x.json"}',
    "packages/cfg/configs/x.json": '{"compilerOptions":{"strict":true}}',
    "packages/cfg/tsconfig.json": '{"compilerOptions":{"strict":false}}',
    "other/y.json": '{"compilerOptions":{"strict":true}}',
    "y.json": '{"compilerOptions":{"strict":true}}',
    "base.json": '{"compilerOptions":{"strict":true}}',
    "packages/cfg/base.json": '{"compilerOptions":{"strict":true}}',
    ...over,
  });
  const web = (files: Record<string, string>) => plan(files).configs.find((c) => c.path === "apps/web/tsconfig.json");
  const withField = (field: string) =>
    base({ "packages/cfg/package.json": JSON.stringify({ name: "@acme/cfg", version: "1.4.0", tsconfig: field }) });

  it("accepts a plain relative tsconfig field", () => {
    for (const ok of ["./configs/x.json", "configs/x.json"]) expect(web(withField(ok))?.partial, ok).toBe(false);
  });

  it("refuses a tsconfig field that is not a plain relative path (TypeScript would not read the same file)", () => {
    for (const bad of [
      "/base.json",
      "/packages/cfg/base.json",
      "\\base.json",
      "configs\\x.json",
      "C:/base.json",
      "c:base.json",
      "file:///base.json",
      "https://x.test/base.json",
      "../../y.json",
      "../../../base.json",
      "./configs/x",
    ]) {
      const c = web(withField(bad));
      expect(c?.partial, bad).toBe(true);
      expect(c?.partialReasons, bad).toEqual(["extends-not-relative:@acme/cfg"]);
    }
  });

  it("refuses a package.json the snapshot could not read or that is too big to prove a name unique", () => {
    const refusals: Record<string, Record<string, string>> = {
      unparseable: base({ "tools/package.json": "{ not json" }),
      notAnObject: base({ "tools/package.json": "[]" }),
      oversized: base({ "tools/package.json": JSON.stringify({ name: "z", pad: "x".repeat(MAX_PACKAGE_JSON_BYTES) }) }),
      tooMany: base(
        Object.fromEntries(Array.from({ length: MAX_PACKAGE_JSONS }, (_, i) => [`gen/${i}/package.json`, "{}"])),
      ),
      totalBytes: base(
        Object.fromEntries(
          Array.from({ length: Math.ceil(MAX_PACKAGE_JSON_TOTAL / (MAX_PACKAGE_JSON_BYTES - 1000)) + 1 }, (_, i) => [
            `big/${i}/package.json`,
            JSON.stringify({ name: `n${i}`, pad: "x".repeat(MAX_PACKAGE_JSON_BYTES - 1000) }),
          ]),
        ),
      ),
    };
    for (const [name, files] of Object.entries(refusals)) {
      const c = web(files);
      expect(c?.partial, name).toBe(true);
      expect(c?.partialReasons, name).toEqual(["extends-not-relative:@acme/cfg"]);
    }
  });

  it("refuses when a package.json was dropped from the snapshot (invalid path), since it could carry the same name", () => {
    const files = base({ "pkgs/../dup/package.json": '{"name":"@acme/cfg","version":"9.9.9"}' });
    const p = createSnapshotVfs(snapshotOf(files), loadLibFiles());
    expect(p.skipped["invalid-path"]).toBe(1);
    const c = planProjects(p).configs.find((x) => x.path === "apps/web/tsconfig.json");
    expect(c?.partial).toBe(true);
  });

  it("refuses the npm/yarn glob route when pnpm-workspace.yaml exists", () => {
    const npm = (extra: Record<string, string> = {}): Record<string, string> => ({
      "package.json": '{"name":"root","workspaces":["packages/*","apps/*"]}',
      "apps/web/package.json": '{"name":"web","dependencies":{"@acme/cfg":"^1.2.0"}}',
      "apps/web/tsconfig.json": '{"extends":"@acme/cfg/base.json"}',
      "apps/web/a.ts": "",
      "packages/cfg/package.json": '{"name":"@acme/cfg","version":"1.4.0"}',
      "packages/cfg/base.json": '{"compilerOptions":{"strict":true}}',
      ...extra,
    });
    expect(web(npm())?.partial).toBe(false);
    expect(web(npm({ "pnpm-workspace.yaml": "packages:\n  - packages/*\n" }))?.partial).toBe(true);
  });
});
