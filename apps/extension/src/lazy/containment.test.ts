import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type ChunkCallAllowance, chunkCallCounts, lintChunk } from "../gates/manifest-lint.ts";

// Containment of the lazy chunk's three approved calls (ADR-0009 T-L3): `chrome.runtime.sendMessage(<identifier>)`, `location.assign(<identifier>)`
// and `location.reload()`. This guard applies lintChunk's own call-count and extension-API rules to every source file the lazy chunk is
// built from, so a call outside its owner file fails here, before the build gate does. The owner files are a CLOSED SET pinned in this
// protected file (there is no editable table): changing which file owns a call needs a gate edit. At most one of each kind exists in the
// whole chunk. Until the wiring change lands the counts are zero, which the at-most rule allows. It edits no gate.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = path.join(SRC, "..", "entrypoints", "lazy.ts");
const CHUNK_SOURCES = [
  "intent.ts",
  "route.ts",
  "routeWatch.ts",
  "githubDom.ts",
  "messages.ts",
  "defShard.ts",
  // The usages client (Alt-click Find Usages, Option A: one lazy.js) parses the worker's reply with these three, so they are in the chunk's
  // import closure and are scanned like every other chunk source (more files scanned, no rule relaxed): usagesMessages.ts is the reply and
  // request parser, pathSafety.ts its path rule (split out of analyzer/protocol.ts so the analyzer protocol is NOT in the chunk), and
  // analyzer/refCoverage.ts the UsagesState type and constants it names.
  "usagesMessages.ts",
  "pathSafety.ts",
  "analyzer/refCoverage.ts",
  // The Cloud definition client (lazy/cloudDefClient.ts) parses the worker's reply with this strict parser; it is scanned like every other chunk source.
  "cloudDefMessages.ts",
  ...fs
    .readdirSync(path.join(SRC, "lazy"))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => `lazy/${f}`),
];
const KINDS = ["send", "assign", "reload"] as const;
type Kind = (typeof KINDS)[number];
type Owners = Readonly<Record<Kind, string>>;

/**
 * The closed set of owner files. send: the transport owner (the only extension API reference in the chunk). assign: the one navigation
 * sink (core). reload: the Refresh wiring (an explicit user action). The wiring change creates sink.ts and refresh.ts under exactly these names.
 */
const OWNERS: Owners = { send: "lazy/boot.ts", assign: "lazy/sink.ts", reload: "lazy/refresh.ts" };

const allowanceOf = (owners: Owners, file: string): ChunkCallAllowance => ({
  send: owners.send === file ? 1 : 0,
  assign: owners.assign === file ? 1 : 0,
  reload: owners.reload === file ? 1 : 0,
});
const apiErrors = (src: string, allow: ChunkCallAllowance) =>
  lintChunk(src, allow).filter((e) => e.includes("extension APIs") || e.includes("at most"));

/** Problems of a set of sources (file -> text) against a closed owner set. Pure, so the seeded controls below can use it. */
function containmentProblems(sources: Readonly<Record<string, string>>, owners: Owners): string[] {
  const problems: string[] = [];
  for (const [file, src] of Object.entries(sources)) {
    const counts = chunkCallCounts(src);
    for (const k of KINDS)
      if (counts[k] > allowanceOf(owners, file)[k])
        problems.push(`${file}: ${counts[k]} ${k} call(s); at most one, and only in ${owners[k]}`);
    problems.push(...apiErrors(src, allowanceOf(owners, file)).map((e) => `${file}: ${e}`));
  }
  for (const k of KINDS) {
    const total = Object.values(sources).reduce((n, src) => n + chunkCallCounts(src)[k], 0);
    if (total > 1) problems.push(`${total} ${k} calls in the chunk; at most one is allowed`);
  }
  return problems;
}

// Statement-anchored import scans: a specifier is taken only from an import/export statement or a literal import() call, never from prose
// in a comment (``from `x` `` in a comment is not an import). Two views of each file are scanned and the results united: the RAW
// text (so a regex literal such as /[/*]/ that fools the comment blanker cannot hide code) and the text with comments blanked
// (so statements are seen after a string that contains a comment opener).
const STATEMENT_FROM = /(?:^|[;}])[ \t]*(?:import|export)\b[^;'"`]*?\bfrom\s*["'`]([^"'`\n]+)["'`]/gm;
const STATEMENT_SIDE_EFFECT = /(?:^|[;}])[ \t]*import\s*["'`]([^"'`\n]+)["'`]/gm;
const DYNAMIC_LITERAL = /\bimport\s*\(\s*["'`]([^"'`\n]+)["'`]\s*\)/g;
const DYNAMIC_OTHER = /\bimport\s*\(\s*[^"'`\s)]/;

/** `src` with // and block comments replaced by a space; string and template literals are skipped (linear, no regex). */
function blankComments(src: string): string {
  const parts: string[] = [];
  let i = 0;
  let last = 0;
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "'" || c === '"' || c === "`") {
      i++;
      while (i < src.length && src[i] !== c) i += src[i] === "\\" ? 2 : 1;
      i++;
    } else if (c === "/" && (d === "/" || d === "*")) {
      const close = d === "/" ? src.indexOf("\n", i) : src.indexOf("*/", i + 2);
      const end = close < 0 ? src.length : d === "/" ? close : close + 2;
      parts.push(src.slice(last, i), " ");
      i = end;
      last = end;
    } else i++;
  }
  parts.push(src.slice(last));
  return parts.join("");
}

/** Import specifiers of one file: literal ones, plus "<non-literal import()>" for a dynamic import whose argument is not a literal. */
function specifiersOf(src: string): string[] {
  const found = new Set<string>();
  const blanked = blankComments(src);
  for (const text of [src, blanked])
    for (const re of [STATEMENT_FROM, STATEMENT_SIDE_EFFECT, DYNAMIC_LITERAL])
      for (const m of text.matchAll(re)) found.add(m[1] ?? "");
  if (DYNAMIC_OTHER.test(blanked)) found.add("<non-literal import()>");
  return [...found];
}

/** Files reachable from `entry` through relative imports (static, type-only and import()), and every non-relative specifier seen. */
function importClosure(entry: string): { files: string[]; bare: string[] } {
  const seen = new Set<string>();
  const bare = new Set<string>();
  const queue = [entry];
  for (let f = queue.pop(); f !== undefined; f = queue.pop()) {
    if (seen.has(f)) continue;
    seen.add(f);
    for (const spec of specifiersOf(fs.readFileSync(f, "utf8"))) {
      if (!spec.startsWith(".")) {
        bare.add(spec);
        continue;
      }
      const base = path.resolve(path.dirname(f), spec);
      const hit = [base, `${base}.ts`, path.join(base, "index.ts")].find(
        (c) => fs.existsSync(c) && fs.statSync(c).isFile(),
      );
      if (hit === undefined) throw new Error(`${f}: cannot resolve ${spec}`);
      queue.push(hit);
    }
  }
  return { files: [...seen], bare: [...bare] };
}

const read = (file: string): string => fs.readFileSync(path.join(SRC, file), "utf8");

describe("lazy chunk containment", () => {
  it("the real chunk sources match the closed owner set and the one-call caps", () => {
    expect(containmentProblems(Object.fromEntries(CHUNK_SOURCES.map((f) => [f, read(f)])), OWNERS)).toEqual([]);
  });

  it.each(CHUNK_SOURCES)("%s references no extension API beyond the calls its owner role allows", (file) => {
    expect(apiErrors(read(file), allowanceOf(OWNERS, file))).toEqual([]);
  });

  it("the owner set names three distinct files below lazy/", () => {
    const names = Object.values(OWNERS);
    expect(new Set(names).size).toBe(3);
    for (const n of names) expect(n).toMatch(/^lazy\/[A-Za-z]+\.ts$/);
  });

  it("the import closure of entrypoints/lazy.ts stays inside CHUNK_SOURCES (nothing else can be bundled unscanned)", () => {
    const { files, bare } = importClosure(ENTRY);
    const inSrc = files.filter((f) => f !== ENTRY).map((f) => path.relative(SRC, f).split(path.sep).join("/"));
    expect(inSrc.filter((f) => !CHUNK_SOURCES.includes(f))).toEqual([]);
    expect(inSrc.length).toBeGreaterThan(0);
    expect(bare).toEqual([]);
  });

  describe("the closure walk (seeded)", () => {
    const walk = (files: Record<string, string>, entry: string) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "closure-"));
      try {
        for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
        const r = importClosure(path.join(dir, entry));
        return { files: r.files.map((f) => path.basename(f)).sort(), bare: r.bare };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
    const leaf = "export const v = 1;\n";
    it("follows relative, type-only and dynamic imports and reports non-relative specifiers", () => {
      const a = 'import { x } from "./b";\nimport type { T } from "./c.ts";\nawait import("./d");\nimport "pkg";\n';
      expect(walk({ "a.ts": a, "b.ts": leaf, "c.ts": leaf, "d.ts": leaf }, "a.ts")).toEqual({
        files: ["a.ts", "b.ts", "c.ts", "d.ts"],
        bare: ["pkg"],
      });
    });
    it("sees several statements on one line and a multi-line import list", () => {
      const a = 'import a from "./b";import c from "./c";\nimport {\n  d,\n  e,\n} from "./d";\nexport * from "./e";\n';
      expect(walk({ "a.ts": a, "b.ts": leaf, "c.ts": leaf, "d.ts": leaf, "e.ts": leaf }, "a.ts").files).toEqual([
        "a.ts",
        "b.ts",
        "c.ts",
        "d.ts",
        "e.ts",
      ]);
    });
    it("does not read a specifier out of comment prose such as: from `x` in a real browser", () => {
      const a =
        "// offset, from `caretPositionFromPoint` in a real browser\n/* and from 'y' here,\n  also import(z) */\nexport const v = 1;\n";
      expect(walk({ "a.ts": a }, "a.ts")).toEqual({ files: ["a.ts"], bare: [] });
    });
    it("is not hidden by a comment opener inside a string or a regex literal", () => {
      const viaString = 'const a = "/*"; import x from "./b"; const c = "*/";\n';
      expect(walk({ "a.ts": viaString, "b.ts": leaf }, "a.ts").files).toEqual(["a.ts", "b.ts"]);
      const viaRegex = 'var r = /[/*]/; import x from "./b";\nvar q = /[*/]/;\n';
      expect(walk({ "a.ts": viaRegex, "b.ts": leaf }, "a.ts").files).toEqual(["a.ts", "b.ts"]);
    });
    it("reports an import() whose argument is not a literal", () => {
      expect(walk({ "a.ts": "await import(u);\n" }, "a.ts").bare).toEqual(["<non-literal import()>"]);
    });
  });

  it("negative control: the extension-API check does fire on an unlisted reference", () => {
    const none = { send: 0, assign: 0, reload: 0 };
    expect(apiErrors("const p = { sendMessage: (m) => chrome.runtime.sendMessage(m) };", none)).not.toEqual([]);
    expect(apiErrors("browser.runtime.getURL('/x')", none)).not.toEqual([]);
  });

  describe("seeded controls on the containment check itself", () => {
    const send = "const f=(m)=>chrome.runtime.sendMessage(m);";
    const assign = "const g=(u)=>location.assign(u);";
    const reload = "const r=()=>location.reload();";
    const owners: Owners = { send: "lazy/transport.ts", assign: "lazy/sink.ts", reload: "lazy/refresh.ts" };
    const good = {
      "lazy/transport.ts": send,
      "lazy/sink.ts": assign,
      "lazy/refresh.ts": reload,
      "lazy/other.ts": "const a=1;",
    };

    it("accepts exactly one call per kind in its owner file, and none at all", () => {
      expect(containmentProblems(good, owners)).toEqual([]);
      expect(containmentProblems({ "lazy/a.ts": "const a=1;" }, owners)).toEqual([]);
    });
    type Row = [name: string, sources: Record<string, string>, fragment: string];
    const rows: Row[] = [
      ["a send outside its owner file", { ...good, "lazy/other.ts": send }, "lazy/other.ts: 1 send"],
      ["an assign outside its owner file", { ...good, "lazy/other.ts": assign }, "lazy/other.ts: 1 assign"],
      ["a reload outside its owner file", { ...good, "lazy/other.ts": reload }, "lazy/other.ts: 1 reload"],
      ["a send in the sink file", { ...good, "lazy/sink.ts": assign + send }, "lazy/sink.ts: 1 send"],
      [
        "an assign in the transport file",
        { ...good, "lazy/transport.ts": send + assign },
        "lazy/transport.ts: 1 assign",
      ],
      ["a second send in the owner file", { ...good, "lazy/transport.ts": send + send }, "2 send call(s)"],
      ["a second assign in the owner file", { ...good, "lazy/sink.ts": assign + assign }, "2 assign call(s)"],
      ["a second reload in the owner file", { ...good, "lazy/refresh.ts": reload + reload }, "2 reload call(s)"],
      [
        "a literal send argument",
        { ...good, "lazy/transport.ts": 'chrome.runtime.sendMessage("x");' },
        "extension APIs",
      ],
      ["a two-argument send", { ...good, "lazy/transport.ts": "chrome.runtime.sendMessage(i,m);" }, "extension APIs"],
      [
        "connect in the owner file",
        { ...good, "lazy/transport.ts": `${send}chrome.runtime.connect();` },
        "extension APIs",
      ],
      [
        "browser.runtime.sendMessage",
        { ...good, "lazy/other.ts": "browser.runtime.sendMessage(m);" },
        "extension APIs",
      ],
    ];
    it.each(rows)("reports %s", (_n, sources, fragment) => {
      expect(containmentProblems(sources, owners).join("\n")).toContain(fragment);
    });
  });
});
