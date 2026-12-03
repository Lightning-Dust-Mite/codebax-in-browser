import { describe, expect, it } from "vitest";
import { fakeEngine } from "../../../tests/support/pyFakeEngine";
import { decodeShard, lookup } from "../../defShard";
import { indexPySnapshot } from "./indexSnapshot";
import { PyCancelled, type PyEngine, type PyOccurrence } from "./port";

const enc = new TextEncoder();
const snap = (o: Record<string, string | Uint8Array>): Map<string, Uint8Array> =>
  new Map(Object.entries(o).map(([k, v]) => [k, typeof v === "string" ? enc.encode(v) : v]));

const BASE = {
  "pkg/util.py": "def helper():\n    pass\nclass Widget:\n    pass\n",
  "app.py":
    "from pkg.util import helper as h\nfrom pkg.util import Widget\nfrom missing.mod import ghost\nfrom os import path\nh()\nWidget()\nghost()\n",
  "other.py": "def ghost():\n    pass\n",
};

function shardOf(out: ReturnType<typeof indexPySnapshot>, path: string) {
  if (out.status === "cancelled") throw new Error("cancelled");
  const bytes = out.shards.get(path);
  if (bytes === undefined) throw new Error(`no shard ${path}`);
  const d = decodeShard(bytes, path);
  if (!d.ok) throw new Error(d.reason);
  return d.shard;
}

describe("indexPySnapshot conventions", () => {
  const out = indexPySnapshot(snap(BASE), fakeEngine);
  it("is complete when nothing is skipped", () => {
    expect(out.status).toBe("complete");
    expect(out.coverage.files).toMatchObject({ indexed: 3, skipped: 0 });
  });
  it("resolves an alias through to the original declaration", () => {
    const s = shardOf(out, "app.py");
    expect(lookup(s, 5, 0)).toEqual({ kind: "definition", path: "pkg/util.py", line: 1, start: 4 });
    expect(lookup(s, 1, 31)).toEqual({ kind: "definition", path: "pkg/util.py", line: 1, start: 4 }); // the alias token itself
  });
  it("maps a constructor call to the class and counts it", () => {
    const s = shardOf(out, "app.py");
    expect(lookup(s, 6, 0)).toEqual({ kind: "definition", path: "pkg/util.py", line: 3, start: 6 });
    expect(out.coverage.occurrences.constructorToClass).toBe(1);
  });
  it("abstains on an unresolved import, even when another file declares the same name (no lexical guess)", () => {
    const s = shardOf(out, "app.py");
    expect(lookup(s, 3, 24)).toEqual({ kind: "abstain" });
    expect(out.coverage.occurrences.abstainedByReason["import-unresolved"]).toBe(1);
  });
  it("labels stdlib as external and counts it", () => {
    expect(lookup(shardOf(out, "app.py"), 4, 15)).toEqual({ kind: "external" });
    expect(out.coverage.occurrences.external).toBe(1);
  });
  it("keeps total = answered + external + abstained", () => {
    const o = out.coverage.occurrences;
    expect(o.total).toBe(o.answered + o.external + o.abstained);
  });
});

describe("determinism", () => {
  it("gives byte-identical shards regardless of snapshot insertion order", () => {
    const a = indexPySnapshot(snap(BASE), fakeEngine);
    const b = indexPySnapshot(snap(Object.fromEntries(Object.entries(BASE).reverse())), fakeEngine);
    if (a.status === "cancelled" || b.status === "cancelled") throw new Error("cancelled");
    expect([...a.shards.keys()]).toEqual([...b.shards.keys()]);
    for (const [k, v] of a.shards) expect(Buffer.from(b.shards.get(k) as Uint8Array).equals(Buffer.from(v))).toBe(true);
    expect(a.coverage).toEqual(b.coverage);
  });
});

describe("bounds make the outcome partial, never complete", () => {
  it("skips a file over the size cap with a typed reason", () => {
    const big = new Uint8Array(1024);
    const out = indexPySnapshot(snap({ ...BASE, "big.py": big }), fakeEngine, { limits: { maxFileBytes: 512 } });
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason["too-large"]).toBe(1);
  });
  it("drops files beyond the file cap deterministically (sorted order)", () => {
    const out = indexPySnapshot(snap(BASE), fakeEngine, { limits: { maxFiles: 2 } });
    expect(out.status).toBe("partial");
    expect(out.coverage.limits.filesDropped).toBe(1);
    if (out.status === "partial") expect([...out.shards.keys()]).toEqual(["app.py", "other.py"]);
  });
  it("skips a file that exhausts its step budget but indexes the others", () => {
    const out = indexPySnapshot(snap({ ...BASE, "spin.py": "#spin\n" }), fakeEngine, {
      limits: { maxStepsPerFile: 5000 },
    });
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason["step-budget"]).toBe(1);
    expect(out.coverage.files.indexed).toBe(3);
  });
  it("skips a file that nests past the depth cap", () => {
    const out = indexPySnapshot(snap({ ...BASE, "deep.py": "#deep\n" }), fakeEngine, { limits: { maxDepth: 10 } });
    expect(out.coverage.files.skippedByReason["depth-limit"]).toBe(1);
    expect(out.status).toBe("partial");
  });
  it("stops at the total step budget and reports the remainder as not analysed", () => {
    const out = indexPySnapshot(snap({ ...BASE, "z.py": "def z():\n    pass\n" }), fakeEngine, {
      limits: { maxStepsTotal: 8 },
    });
    expect(out.status).toBe("partial");
    expect(out.coverage.limits.totalStepsExhausted).toBe(true);
    expect(out.coverage.files.skippedByReason["not-analyzed"]).toBeGreaterThan(0);
  });
  it("skips a file whose engine throws, and a file that is not UTF-8", () => {
    const out = indexPySnapshot(
      snap({ ...BASE, "bad.py": "#boom\n", "latin.py": new Uint8Array([0xff, 0xfe, 0x41]) }),
      fakeEngine,
    );
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason).toMatchObject({ "engine-error": 1, "not-utf8": 1 });
  });
  it("skips and counts a file with a lone CR, but accepts CRLF and LF", () => {
    const out = indexPySnapshot(
      snap({ ...BASE, "mac.py": "a = 1\rb = 2\r", "win.py": "a = 1\r\nb = 2\r\n" }),
      fakeEngine,
    );
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason).toEqual({ "lone-cr": 1 });
    expect(out.status !== "cancelled" && out.shards.has("mac.py")).toBe(false);
    expect(out.status !== "cancelled" && out.shards.has("win.py")).toBe(true);
  });
  it("refuses invalid paths but ignores non-Python files without degrading the outcome", () => {
    const ok = indexPySnapshot(snap({ ...BASE, "README.md": "x", "a.js": "x" }), fakeEngine);
    expect(ok.status).toBe("complete");
    expect(ok.coverage.files.ignored).toBe(2);
    const bad = indexPySnapshot(snap({ ...BASE, "../escape.py": "x" }), fakeEngine);
    expect(bad.status).toBe("partial");
    expect(bad.coverage.files.skippedByReason["invalid-path"]).toBe(1);
  });
});

describe("engine contract", () => {
  const withOccs = (occs: PyOccurrence[]): PyEngine => ({
    id: "t",
    version: "0",
    analyzeFile: (_f, ctx) => {
      ctx.step();
      return occs;
    },
  });
  it("skips a file whose occurrences overlap", () => {
    const e = withOccs([
      { line: 1, start: 0, end: 5, target: { kind: "external" } },
      { line: 1, start: 3, end: 6, target: { kind: "external" } },
    ]);
    const out = indexPySnapshot(snap({ "a.py": "x" }), e);
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason["contract-violation"]).toBe(1);
  });
  it("turns a definition target outside the snapshot into an explicit abstention", () => {
    const e = withOccs([
      { line: 1, start: 0, end: 1, target: { kind: "definition", at: { path: "nope.py", line: 1, col: 0 } } },
    ]);
    const out = indexPySnapshot(snap({ "a.py": "x" }), e);
    expect(out.status).toBe("complete");
    expect(out.coverage.occurrences.abstainedByReason["target-outside-snapshot"]).toBe(1);
  });
  it("records the class for a constructor even when an __init__ is offered", () => {
    const e = withOccs([
      {
        line: 1,
        start: 0,
        end: 1,
        target: {
          kind: "constructor",
          cls: { path: "a.py", line: 2, col: 6 },
          init: { path: "a.py", line: 3, col: 8 },
        },
      },
    ]);
    const out = indexPySnapshot(snap({ "a.py": "x" }), e);
    expect(lookup(shardOf(out, "a.py"), 1, 0)).toEqual({ kind: "definition", path: "a.py", line: 2, start: 6 });
  });
});

describe("cooperative cancellation", () => {
  it("returns cancelled with no shards when cancelled before start", () => {
    const out = indexPySnapshot(snap(BASE), fakeEngine, { cancel: { isCancellationRequested: () => true } });
    expect(out.status).toBe("cancelled");
    expect("shards" in out).toBe(false);
  });
  it("stops mid-file at the next step and never reports complete", () => {
    let calls = 0;
    const out = indexPySnapshot(snap(BASE), fakeEngine, { cancel: { isCancellationRequested: () => ++calls > 4 } });
    expect(out.status).toBe("cancelled");
    expect(out.coverage.cancelled).toBe(true);
  });
});

describe("fail-closed against a hostile engine", () => {
  const raw = (fn: () => unknown): PyEngine => ({
    id: "t",
    version: "0",
    analyzeFile: (_f, ctx) => {
      ctx.step();
      return fn() as readonly PyOccurrence[];
    },
  });
  const occ = (over: Record<string, unknown>): unknown => ({
    line: 1,
    start: 0,
    end: 1,
    target: { kind: "external" },
    ...over,
  });
  const violates = (engine: PyEngine, files = { "a.py": "xyz\nabc" }) => {
    const out = indexPySnapshot(snap(files), engine);
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason["contract-violation"]).toBe(1);
    return out;
  };

  it("survives null, non-array and garbage output without aborting the job", () => {
    for (const bad of [
      null,
      undefined,
      7,
      "x",
      {},
      [null],
      [1],
      [occ({ target: undefined })],
      [occ({ target: null })],
    ]) {
      const out = violates(raw(() => bad));
      expect(out.coverage.limits.aborted).toBe(false);
    }
  });
  it("still indexes the other files when one file is garbage", () => {
    const e: PyEngine = {
      id: "t",
      version: "0",
      analyzeFile: (f, ctx) => {
        ctx.step();
        return f.path === "a.py" ? (null as never) : [];
      },
    };
    const out = indexPySnapshot(snap({ "a.py": "x", "b.py": "x" }), e);
    expect(out.status).toBe("partial");
    expect(out.coverage.files).toMatchObject({ indexed: 1, skipped: 1 });
    expect(out.coverage.limits.aborted).toBe(false);
  });
  it("rejects a definition without a position, with a non-string path, or with a wrong kind", () => {
    violates(raw(() => [occ({ target: { kind: "definition" } })]));
    violates(raw(() => [occ({ target: { kind: "definition", at: { path: 5, line: 1, col: 0 } } })]));
    violates(raw(() => [occ({ target: { kind: "teleport" } })]));
    violates(raw(() => [occ({ target: { kind: "abstain", reason: "because" } })]));
  });
  it("rejects integers that would wrap in a Uint32Array instead of encoding a wrong target", () => {
    const at = { path: "a.py", line: 2 ** 32 + 5, col: 0 };
    violates(raw(() => [occ({ target: { kind: "definition", at } })]));
    violates(raw(() => [occ({ line: 2 ** 32 + 5 })]));
    violates(raw(() => [occ({ end: 2 ** 32 + 1 })]));
    violates(raw(() => [occ({ start: -1 })]));
    violates(raw(() => [occ({ start: 0.5, end: 1 })]));
    violates(raw(() => [occ({ start: Number.NaN })]));
  });
  it("rejects occurrences beyond the file text", () => {
    violates(raw(() => [occ({ line: 3 })])); // text has 2 lines
    violates(raw(() => [occ({ start: 0, end: 4 })])); // line 1 is 3 characters
  });
  it("rejects duplicate occurrences but accepts unsorted ones deterministically", () => {
    const a = occ({ line: 2, start: 0, end: 3 });
    const b = occ({ line: 1, start: 0, end: 3 });
    violates(raw(() => [b, b]));
    const sorted = indexPySnapshot(
      snap({ "a.py": "xyz\nabc" }),
      raw(() => [b, a]),
    );
    const shuffled = indexPySnapshot(
      snap({ "a.py": "xyz\nabc" }),
      raw(() => [a, b]),
    );
    expect(sorted.status).toBe("complete");
    if (sorted.status !== "complete" || shuffled.status !== "complete") return;
    expect(
      Buffer.from(sorted.shards.get("a.py") as Uint8Array).equals(
        Buffer.from(shuffled.shards.get("a.py") as Uint8Array),
      ),
    ).toBe(true);
  });
  it("caps occurrences per file before copying", () => {
    const out = indexPySnapshot(
      snap({ "a.py": "x" }),
      raw(() => new Array(10).fill(occ({}))),
      {
        limits: { maxOccurrencesPerFile: 5 },
      },
    );
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason["occurrence-limit"]).toBe(1);
  });
  it("still skips a file whose engine swallows a limit error and returns normally", () => {
    const swallow: PyEngine = {
      id: "t",
      version: "0",
      analyzeFile: (_f, ctx) => {
        try {
          for (;;) ctx.step(1000);
        } catch {
          return [];
        }
      },
    };
    const out = indexPySnapshot(snap({ "a.py": "x" }), swallow, { limits: { maxStepsPerFile: 5000 } });
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason["step-budget"]).toBe(1);
    const deep: PyEngine = {
      id: "t",
      version: "0",
      analyzeFile: (_f, ctx) => {
        ctx.step();
        try {
          for (;;) ctx.enter();
        } catch {
          return [];
        }
      },
    };
    const o2 = indexPySnapshot(snap({ "a.py": "x" }), deep, { limits: { maxDepth: 3 } });
    expect(o2.status).toBe("partial");
    expect(o2.coverage.files.skippedByReason["depth-limit"]).toBe(1);
  });
  it("treats a non-empty file analysed with zero steps as a contract violation", () => {
    violates({ id: "t", version: "0", analyzeFile: () => [] });
  });
  it("does not let leave() drive the depth below zero and bypass maxDepth", () => {
    const e: PyEngine = {
      id: "t",
      version: "0",
      analyzeFile: (_f, ctx) => {
        ctx.step();
        for (let i = 0; i < 100; i++) ctx.leave();
        for (let i = 0; i < 3; i++) ctx.enter();
        return [];
      },
    };
    const out = indexPySnapshot(snap({ "a.py": "x" }), e, { limits: { maxDepth: 2 } });
    expect(out.coverage.files.skippedByReason["depth-limit"]).toBe(1);
  });
  it("reports partial with aborted when the cancellation token itself throws", () => {
    const out = indexPySnapshot(snap(BASE), fakeEngine, {
      cancel: {
        isCancellationRequested: () => {
          throw new Error("token bug");
        },
      },
    });
    expect(out.status).toBe("partial");
    expect(out.coverage.limits.aborted).toBe(true);
  });
  it("abstains with path-table-full once the shard path table is exhausted", () => {
    const n = 4100;
    const files: Record<string, string> = { "a.py": "x".repeat(n) };
    for (let i = 0; i < n; i++) files[`t${i}.py`] = "";
    const e: PyEngine = {
      id: "t",
      version: "0",
      analyzeFile: (f, ctx) => {
        ctx.step();
        if (f.path !== "a.py") return [];
        return Array.from({ length: n }, (_, i) => ({
          line: 1,
          start: i,
          end: i + 1,
          target: { kind: "definition" as const, at: { path: `t${i}.py`, line: 1, col: 0 } },
        }));
      },
    };
    const out = indexPySnapshot(snap(files), e);
    expect(out.status).toBe("complete");
    expect(out.coverage.occurrences.abstainedByReason["path-table-full"]).toBeGreaterThan(0);
    expect(out.coverage.occurrences.answered + out.coverage.occurrences.abstained).toBe(n);
  });

  it("does not end the run as complete when an engine throws PyCancelled nobody requested", () => {
    const rogue: PyEngine = {
      id: "t",
      version: "0",
      analyzeFile: (_f, ctx) => {
        ctx.step();
        throw new PyCancelled();
      },
    };
    const out = indexPySnapshot(snap({ "a.py": "x", "b.py": "y" }), rogue);
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason["engine-error"]).toBe(2);
  });
});
