// Executable language-provider contract (CIB-120, ADR-0018 section 7). One suite, run against every provider that exists today:
// TypeScript (the real compiler-backed indexer) and Python (the real driver around the FAKE test engine; the real Pyright engine is
// not run here). It pins what a provider must satisfy at the seams that exist TODAY (analysisKey, the indexers, the wire mapping and
// the protocol parsers). There is no registry module yet (ADR-0018 M1/M2), so nothing here imports one. Adding a language means adding
// one entry to PROVIDERS and passing the same suite.
import { describe, expect, it } from "vitest";
import { FROM_SW, fakePort, key, RUNTIME_ID, SW_URL } from "../../tests/support/analyzerPort";
import { fakeEngine } from "../../tests/support/pyFakeEngine";
import { loadLibFiles, snapshotOf } from "../../tests/support/tsLibs";
import { decodeShard, type Hit, lookup } from "../defShard";
import { indexPySnapshot } from "../indexer/py/indexSnapshot";
import { toWirePyVerdict } from "../indexer/py/wirePyVerdict";
import { analyze } from "../indexer/ts/analyzerHost";
import { startOffscreenHandler, toWireVerdict } from "../indexer/ts/offscreenHandler";
import { checkShard, isWellFormedKey, keyString } from "../snapshot";
import { makeSnapshotIdentity } from "../snapshot/identity";
import {
  type AnalyzerLanguage,
  configFingerprint,
  languageOfPath,
  PY_ANALYZER,
  snapshotKeyFor,
  TS_ANALYZER,
} from "./analysisKey";
import {
  CHANNEL,
  LIMITS,
  PROTOCOL_VERSION,
  parseOffscreenToSw,
  parseSwToOffscreen,
  type WireVerdict,
} from "./protocol";

type Snapshot = Map<string, Uint8Array>;
type Run = { shards: Map<string, Uint8Array>; wire: WireVerdict };

type Provider = {
  name: string;
  language: AnalyzerLanguage;
  analyzer: { readonly id: string; readonly version: string };
  /** Paths this provider owns, and paths of the other provider's language that it must never touch. */
  own: { src: string; lib: string };
  foreign: string;
  /** A snapshot where `main` calls a symbol declared in `lib`, and one where it calls a symbol whose module is missing. */
  resolvable: { files: Record<string, string>; at: { path: string; line: number; col: number }; target: string };
  unresolved: { files: Record<string, string>; at: { path: string; line: number; col: number } };
  /** A call that follows an astral (non-BMP) character on the same line: `at` is the UTF-16 column of the call. */
  astral: { files: Record<string, string>; at: { path: string; line: number }; callee: string; target: string };
  /** `util` + `app` that also exist (same stem) in the other language: for the leakage test. */
  mixed: Record<string, string>;
  run(files: Snapshot): Run;
};

const ts = (files: Snapshot): Run => {
  const v = analyze({ language: "typescript", files, inputComplete: true, libFiles: loadLibFiles() });
  if (v.status !== "complete") throw new Error(`typescript provider answered ${v.status}`);
  return { shards: v.shards, wire: toWireVerdict(v) };
};
const py = (files: Snapshot): Run => {
  const out = indexPySnapshot(files, fakeEngine);
  if (out.status !== "complete") throw new Error(`python provider answered ${out.status}`);
  const wire = toWirePyVerdict({ status: "complete", cacheable: true, shards: out.shards, coverage: out.coverage });
  return { shards: out.shards, wire };
};

const PROVIDERS: Provider[] = [
  {
    name: "typescript",
    language: "typescript",
    analyzer: TS_ANALYZER,
    own: { src: "src/app.ts", lib: "src/util.ts" },
    foreign: "src/app.py",
    resolvable: {
      files: { "util.ts": "export function helper() {}\n", "app.ts": 'import { helper } from "./util";\nhelper();\n' },
      at: { path: "app.ts", line: 2, col: 0 },
      target: "util.ts",
    },
    unresolved: {
      files: { "other.ts": "export function ghost() {}\n", "app.ts": 'import { ghost } from "./missing";\nghost();\n' },
      at: { path: "app.ts", line: 2, col: 0 },
    },
    astral: {
      files: {
        "util.ts": "export function helper() {}\n",
        "app.ts": 'import { helper } from "./util";\nconst s = "\u{1F600}"; helper();\n',
      },
      at: { path: "app.ts", line: 2 },
      callee: "helper",
      target: "util.ts",
    },
    mixed: {
      "util.ts": "export function helper() {}\n",
      "app.ts": 'import { helper } from "./util";\nhelper();\n',
      "util.py": "def helper():\n    pass\n",
      "app.py": "from util import helper\nhelper()\n",
    },
    run: ts,
  },
  {
    name: "python",
    language: "python",
    analyzer: PY_ANALYZER,
    own: { src: "src/app.py", lib: "src/util.py" },
    foreign: "src/app.ts",
    resolvable: {
      files: { "util.py": "def helper():\n    pass\n", "app.py": "from util import helper\nhelper()\n" },
      at: { path: "app.py", line: 2, col: 0 },
      target: "util.py",
    },
    unresolved: {
      files: { "other.py": "def ghost():\n    pass\n", "app.py": "from missing import ghost\nghost()\n" },
      at: { path: "app.py", line: 1, col: 20 },
    },
    astral: {
      files: {
        "util.py": "def helper():\n    pass\n",
        "app.py": 'from util import helper\ns = "\u{1F600}"; helper()\n',
      },
      at: { path: "app.py", line: 2 },
      callee: "helper",
      target: "util.py",
    },
    mixed: {
      "util.ts": "export function helper() {}\n",
      "app.ts": 'import { helper } from "./util";\nhelper();\n',
      "util.py": "def helper():\n    pass\n",
      "app.py": "from util import helper\nhelper()\n",
    },
    run: py,
  },
];

const identity = makeSnapshotIdentity({ repoId: 7, sha: "a".repeat(40), owner: "o", repo: "r" });
if (identity === null) throw new Error("fixture identity is invalid");

const hitAt = (r: Run, at: { path: string; line: number; col: number }): Hit | null => {
  const bytes = r.shards.get(at.path);
  if (bytes === undefined) throw new Error(`no shard for ${at.path}`);
  const d = decodeShard(bytes, at.path);
  if (!d.ok) throw new Error(`shard does not decode: ${d.reason}`);
  return lookup(d.shard, at.line, at.col);
};
const entries = (m: Map<string, Uint8Array>): [string, number[]][] =>
  [...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, b]) => [p, [...b]]);
const reversed = (files: Snapshot): Snapshot => new Map([...files].reverse());

describe.each(PROVIDERS)("language provider contract: $name", (p) => {
  describe("identity and snapshot binding", () => {
    it("routes its own paths to its language and none of the other provider's", () => {
      expect(languageOfPath(p.own.src)).toBe(p.language);
      expect(languageOfPath(p.own.lib)).toBe(p.language);
      expect(languageOfPath(p.foreign)).not.toBe(p.language);
    });
    it("uses a wire language id the protocol accepts", () => {
      expect(p.language).toMatch(/^[a-z]+$/);
      expect(p.language.length).toBeLessThanOrEqual(LIMITS.maxLanguage);
    });
    it("builds a well-formed key carrying exactly its analyzer id and version", async () => {
      const k = snapshotKeyFor(identity, await configFingerprint(new Map(), p.language), p.language);
      expect(isWellFormedKey(k)).toBe(true);
      expect(k.analyzer).toEqual({ id: p.analyzer.id, version: p.analyzer.version });
      expect(p.analyzer.version).not.toBe("");
    });
    it("never lets a shard stored under another provider's key answer for this one", async () => {
      const other = PROVIDERS.filter((o) => o.analyzer.id !== p.analyzer.id);
      const fp = await configFingerprint(new Map(), p.language);
      const wanted = snapshotKeyFor(identity, fp, p.language);
      for (const o of other) {
        const stored = snapshotKeyFor(identity, fp, o.language);
        expect(keyString(stored)).not.toBe(keyString(wanted));
        expect(checkShard(wanted, stored)).toMatchObject({
          ok: false,
          mismatched: expect.arrayContaining(["analyzer"]),
        });
      }
    });
    it("refuses a shard stored for another commit as a source mismatch, not a re-index", async () => {
      const fp = await configFingerprint(new Map(), p.language);
      const wanted = snapshotKeyFor(identity, fp, p.language);
      const stored = { ...wanted, sha: "b".repeat(40) };
      expect(checkShard(wanted, stored)).toMatchObject({ ok: false, action: "refuse" });
    });
    it("emits only shards bound to snapshot paths, each decoding under its own path", () => {
      const files = snapshotOf(p.resolvable.files);
      const r = p.run(files);
      expect(r.shards.size).toBeGreaterThan(0);
      for (const [path, bytes] of r.shards) {
        expect(files.has(path)).toBe(true);
        const d = decodeShard(bytes, path);
        expect(d.ok).toBe(true);
        if (d.ok) for (const t of d.shard.paths) expect(files.has(t)).toBe(true);
      }
      expect(decodeShard([...r.shards.values()][0] as Uint8Array, "not/the/path.x").ok).toBe(false);
    });
    it("resolves a symbol declared in the snapshot to that declaration", () => {
      const r = p.run(snapshotOf(p.resolvable.files));
      expect(hitAt(r, p.resolvable.at)).toMatchObject({ kind: "definition", path: p.resolvable.target });
    });
    it("counts columns in UTF-16 code units after an astral character on the same line", () => {
      const { files, at, callee, target } = p.astral;
      const text = files[at.path] ?? "";
      const units = (text.split("\n")[at.line - 1] ?? "").indexOf(callee);
      const codePoints = [...(text.split("\n")[at.line - 1] ?? "").slice(0, units)].length;
      expect(units).toBeGreaterThan(codePoints);
      const r = p.run(snapshotOf(files));
      expect(hitAt(r, { path: at.path, line: at.line, col: units })).toMatchObject({
        kind: "definition",
        path: target,
      });
      expect(hitAt(r, { path: at.path, line: at.line, col: codePoints })).toBeNull();
    });
  });

  describe("abstain on unknown", () => {
    it("abstains for an unresolved import even when another file declares the same name", () => {
      const r = p.run(snapshotOf(p.unresolved.files));
      const hit = hitAt(r, p.unresolved.at);
      expect(hit).toEqual({ kind: "abstain" });
    });
    it("never reports a definition target outside the snapshot", () => {
      const files = snapshotOf(p.unresolved.files);
      const r = p.run(files);
      for (const [path, bytes] of r.shards) {
        const d = decodeShard(bytes, path);
        if (!d.ok) throw new Error(d.reason);
        for (let i = 0; i < d.shard.flags.length; i++) {
          if (((d.shard.flags[i] as number) & 3) === 0)
            expect(files.has(d.shard.paths[d.shard.targets[3 * i] as number] as string)).toBe(true);
        }
      }
    });
  });

  describe("no cross-language leakage", () => {
    it("indexes only its own language's files and targets only its own language's files", () => {
      const files = snapshotOf(p.mixed);
      const r = p.run(files);
      const mine = (path: string): boolean => languageOfPath(path) === p.language;
      expect(r.shards.size).toBeGreaterThan(0);
      for (const [path, bytes] of r.shards) {
        expect(mine(path)).toBe(true);
        const d = decodeShard(bytes, path);
        if (!d.ok) throw new Error(d.reason);
        for (const t of d.shard.paths) expect(mine(t)).toBe(true);
      }
    });
    it("gives the same shards for its files whether or not the other language's files are present", () => {
      const all = snapshotOf(p.mixed);
      const onlyMine = new Map([...all].filter(([path]) => languageOfPath(path) === p.language));
      expect(entries(p.run(all).shards)).toEqual(entries(p.run(onlyMine).shards));
    });
  });

  describe("deterministic output", () => {
    it("is byte-identical across runs and across snapshot insertion order", () => {
      const files = snapshotOf(p.mixed);
      const a = p.run(files);
      expect(entries(p.run(files).shards)).toEqual(entries(a.shards));
      const b = p.run(reversed(files));
      expect(entries(b.shards)).toEqual(entries(a.shards));
      expect(b.wire).toEqual(a.wire);
    }, 60_000); // Three real TypeScript compiler builds (mixed snapshot, repeated, then reversed); the default 5 s is tight on a loaded CI runner.
  });

  describe("protocol parse strictness", () => {
    const result = (verdict: unknown): Record<string, unknown> => ({
      channel: CHANNEL,
      v: PROTOCOL_VERSION,
      type: "result",
      id: "req-00000001",
      verdict,
    });
    it("accepts the exact wire verdict this provider produces", () => {
      const { wire } = p.run(snapshotOf(p.resolvable.files));
      expect(parseOffscreenToSw(result(wire))).toMatchObject({
        ok: true,
        value: { type: "result", verdict: { status: "complete" } },
      });
    });
    it("accepts a request naming its language and refuses an empty or oversized one", () => {
      const req = (language: string): unknown => ({
        channel: CHANNEL,
        v: PROTOCOL_VERSION,
        type: "analyze",
        id: "req-00000001",
        key: key(),
        language,
        files: { kind: "bytes", entries: [] },
        inputComplete: true,
      });
      expect(parseSwToOffscreen(req(p.language)).ok).toBe(true);
      expect(parseSwToOffscreen(req("")).ok).toBe(false);
      expect(parseSwToOffscreen(req("x".repeat(LIMITS.maxLanguage + 1))).ok).toBe(false);
    });
    it.each<[string, (w: Record<string, unknown>) => unknown]>([
      ["an unknown verdict key", (w) => ({ ...w, extra: 1 })],
      ["an unknown status", (w) => ({ ...w, status: "done" })],
      ["a negative coverage count", (w) => ({ ...w, coverage: { indexed: -1, skipped: 0 } })],
      ["a traversal shard path", (w) => ({ ...w, shards: [{ path: "../x", bytes: new Uint8Array(1) }] })],
      [
        "a case-colliding shard path",
        (w) => ({
          ...w,
          shards: [
            { path: "A.x", bytes: new Uint8Array(1) },
            { path: "a.x", bytes: new Uint8Array(1) },
          ],
        }),
      ],
      [
        "an own __proto__ key",
        () => JSON.parse('{"status":"unavailable","reason":"analyzer-error","__proto__":{"x":1}}'),
      ],
      ["an unknown unavailable reason", () => ({ status: "unavailable", reason: "no-engine-yet" })],
    ])("refuses %s", (_name, mutate) => {
      const { wire } = p.run(snapshotOf(p.resolvable.files));
      expect(parseOffscreenToSw(result(mutate(wire as unknown as Record<string, unknown>))).ok).toBe(false);
    });
  });
});

describe("language provider contract: unknown language", () => {
  const files = snapshotOf({ "a.rb": "def x; end\n" });

  it("is an explicit unavailable verdict from the TypeScript host, never an empty complete one", () => {
    for (const language of ["ruby", "Python", "", "typescript "]) {
      expect(analyze({ language, files, inputComplete: true, libFiles: loadLibFiles() })).toEqual({
        status: "unavailable",
        reason: "unsupported-language",
      });
    }
  });
  it("is unsupported-language on the wire when the offscreen handler has no provider for it", () => {
    for (const language of ["ruby", "python"]) {
      const port = fakePort();
      const queue: (() => void)[] = [];
      startOffscreenHandler({
        port,
        runtimeId: RUNTIME_ID,
        swUrl: SW_URL,
        getLibFiles: () => loadLibFiles(),
        resolveRef: () => null,
        analyze,
        schedule: (fn) => void queue.push(fn),
      });
      port.deliver(
        {
          channel: CHANNEL,
          v: PROTOCOL_VERSION,
          type: "analyze",
          id: "req-00000001",
          key: key(),
          language,
          files: { kind: "bytes", entries: [{ path: "a.rb", bytes: new TextEncoder().encode("x") }] },
          inputComplete: true,
        },
        FROM_SW,
      );
      for (const fn of queue.splice(0)) fn();
      expectUnsupported(port.sent);
    }
  });
  it("routes headers, generated and derived artefacts by their own suffix only", () => {
    const table: [string, AnalyzerLanguage | null][] = [
      ["include/a.h", null],
      ["include/a.hpp", null],
      ["src/a.c", null],
      ["a.pyc", null],
      ["a.pyw", null],
      ["a.js.map", null],
      ["a.ts.snap", null],
      ["api/schema.generated.ts", "typescript"],
      ["dist/app.min.js", "javascript"],
      ["proto/a_pb2.py", "python"],
      ["proto/a_pb2.pyi", "python"],
      ["types/a.d.cts", "typescript"],
      ["types/a.d.mts", "typescript"],
    ];
    for (const [path, lang] of table) expect([path, languageOfPath(path)]).toEqual([path, lang]);
  });
  it("keeps one project's TypeScript and JavaScript files on one analyzer and others on none", () => {
    const paths = ["src/a.ts", "src/b.js", "src/c.tsx", "src/d.mjs", "src/e.h", "src/f.generated.d.ts"];
    const analyzers = new Set(
      paths.flatMap((p) => {
        const lang = languageOfPath(p);
        return lang === null ? [] : [snapshotKeyFor(identity, "f", lang).analyzer.id];
      }),
    );
    expect([...analyzers]).toEqual([TS_ANALYZER.id]);
  });
  it("routes no path of an unknown suffix, case variant or dotted directory to a provider", () => {
    for (const path of ["a.rb", "FOO.PY", "A.TS", "a.json", "README.md", "", "dir.py/file", "x.py.txt", "a.d.ts.map"])
      expect(languageOfPath(path)).toBeNull();
  });
});

function expectUnsupported(sent: unknown[]): void {
  const results = sent.filter((m) => (m as { type?: string }).type === "result") as { verdict: WireVerdict }[];
  expect(results).toHaveLength(1);
  expect(results[0]?.verdict).toEqual({ status: "unavailable", reason: "unsupported-language" });
}

describe("language provider contract: registry-wide invariants", () => {
  it("has unique analyzer id per distinct engine and distinct option fingerprints", async () => {
    const ids = PROVIDERS.map((p) => p.analyzer.id);
    expect(new Set(ids).size).toBe(ids.length);
    const files = snapshotOf({ "a.ts": "", "tsconfig.json": "{}" });
    const fps = await Promise.all(PROVIDERS.map((p) => configFingerprint(files, p.language)));
    expect(new Set(fps).size).toBe(fps.length);
  });
  it("shares one analyzer and one fingerprint between TypeScript and JavaScript", async () => {
    const files = snapshotOf({ "a.ts": "", "b.js": "", "tsconfig.json": "{}" });
    expect(await configFingerprint(files, "javascript")).toBe(await configFingerprint(files, "typescript"));
    expect(snapshotKeyFor(identity, "f", "javascript").analyzer).toEqual(
      snapshotKeyFor(identity, "f", "typescript").analyzer,
    );
  });
  it("lets a config file change a TypeScript fingerprint but never a Python one", async () => {
    const a = snapshotOf({ "a.py": "", "tsconfig.json": "{}" });
    const b = snapshotOf({ "a.py": "", "tsconfig.json": '{"x":1}' });
    expect(await configFingerprint(a, "python")).toBe(await configFingerprint(b, "python"));
    expect(await configFingerprint(a, "typescript")).not.toBe(await configFingerprint(b, "typescript"));
  });
  it("routes every suffix to exactly one language (the families are disjoint)", () => {
    const table: [string, AnalyzerLanguage | null][] = [
      ["a.ts", "typescript"],
      ["a.tsx", "typescript"],
      ["a.mts", "typescript"],
      ["a.cts", "typescript"],
      ["a.d.ts", "typescript"],
      ["a.js", "javascript"],
      ["a.jsx", "javascript"],
      ["a.mjs", "javascript"],
      ["a.cjs", "javascript"],
      ["a.py", "python"],
      ["a.pyi", "python"],
    ];
    for (const [path, lang] of table) expect(languageOfPath(path)).toBe(lang);
  });
});
