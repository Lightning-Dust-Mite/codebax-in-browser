import { describe, expect, it } from "vitest";
import { decodeShard, lookup } from "../../defShard";
import { indexPySnapshot } from "./indexSnapshot";
import {
  createCodebaxPyEngine,
  type NavOccurrenceLike,
  type NavTargetLike,
  PY_OVERLAY_GAPS,
  PyAdapterError,
  toPyTarget,
} from "./navAdapter";

const enc = new TextEncoder();
const snapshot = (entries: Record<string, string>): Map<string, Uint8Array> =>
  new Map(Object.entries(entries).map(([k, v]) => [k, enc.encode(v)]));
const engineOver = (byPath: Record<string, readonly NavOccurrenceLike[] | Error>) =>
  createCodebaxPyEngine(
    {
      occurrences(path) {
        const found = byPath[path];
        if (found === undefined || found instanceof Error) throw found ?? new RangeError(`not in snapshot: ${path}`);
        return found;
      },
    },
    { id: "fake-overlay", version: "0" },
  );
const at = { path: "m.py", line: 1, col: 0 };

describe("toPyTarget", () => {
  it("maps a repository definition and keeps multi", () => {
    expect(toPyTarget({ kind: "definition", at })).toEqual({ kind: "definition", at });
    expect(toPyTarget({ kind: "definition", at, multi: true })).toEqual({ kind: "definition", at, multi: true });
  });

  it("maps a constructor to its class and never invents an __init__ position", () => {
    const t = toPyTarget({ kind: "constructor", cls: at });
    expect(t).toEqual({ kind: "constructor", cls: at });
    expect(Object.keys(t)).not.toContain("init");
  });

  it("drops the external marker: the product target carries no label or path", () => {
    const t = toPyTarget({ kind: "external", marker: "stdlib" });
    expect(t).toEqual({ kind: "external" });
    expect(Object.keys(t)).toEqual(["kind"]);
  });

  it.each(["import-unresolved", "no-declaration", "no-symbol", "target-outside-snapshot"] as const)(
    "keeps the abstain reason %s",
    (reason) => {
      expect(toPyTarget({ kind: "abstain", reason })).toEqual({ kind: "abstain", reason });
    },
  );

  it.each([
    ["not an object", null],
    ["unknown kind", { kind: "unavailable", reason: "malformed-path" }],
    ["abstain reason outside the product vocabulary", { kind: "abstain", reason: "dynamic-eval" }],
    ["abstain without a reason", { kind: "abstain" }],
    ["definition without a position", { kind: "definition" }],
    ["position with a string line", { kind: "definition", at: { path: "m.py", line: "1", col: 0 } }],
    ["constructor without a class", { kind: "constructor" }],
  ])("refuses %s instead of guessing", (_name, bad) => {
    expect(() => toPyTarget(bad)).toThrow(PyAdapterError);
  });
});

describe("createCodebaxPyEngine through the product indexer", () => {
  it("indexes a file and counts each target kind", () => {
    const files = snapshot({ "m.py": "class C: pass\nC()\nimport os\nz\n" });
    const engine = engineOver({
      "m.py": [
        { line: 1, start: 6, end: 7, target: { kind: "definition", at: { path: "m.py", line: 1, col: 6 } } },
        { line: 2, start: 0, end: 1, target: { kind: "constructor", cls: { path: "m.py", line: 1, col: 6 } } },
        { line: 3, start: 7, end: 9, target: { kind: "external", marker: "stdlib" } },
        { line: 4, start: 0, end: 1, target: { kind: "abstain", reason: "no-declaration" } },
      ],
    });
    const out = indexPySnapshot(files, engine);
    expect(out.status).toBe("complete");
    expect(out.coverage.engine).toEqual({ id: "fake-overlay", version: "0" });
    expect(out.coverage.occurrences).toMatchObject({
      total: 4,
      answered: 2,
      constructorToClass: 1,
      external: 1,
      abstained: 1,
      abstainedByReason: { "no-declaration": 1 },
    });
    const shard = out.status === "cancelled" ? null : out.shards.get("m.py");
    const decoded = decodeShard(shard as Uint8Array, "m.py");
    expect(decoded.ok && lookup(decoded.shard, 2, 0)).toEqual({ kind: "definition", path: "m.py", line: 1, start: 6 });
    expect(decoded.ok && lookup(decoded.shard, 3, 8)).toEqual({ kind: "external" });
  });

  it("keeps UTF-16 columns across an astral character and does not answer at the code-point column", () => {
    // `x = "😀"; y = 1`: the emoji is two UTF-16 units, so `y` starts at UTF-16 column 10 but code-point column 9.
    const files = snapshot({ "m.py": 'x = "\u{1F600}"; y = 1\n' });
    const engine = engineOver({
      "m.py": [{ line: 1, start: 10, end: 11, target: { kind: "definition", at: { path: "m.py", line: 1, col: 0 } } }],
    });
    const out = indexPySnapshot(files, engine);
    expect(out.status).toBe("complete");
    const decoded = decodeShard((out as { shards: Map<string, Uint8Array> }).shards.get("m.py") as Uint8Array, "m.py");
    if (!decoded.ok) throw new Error("shard did not decode");
    expect(lookup(decoded.shard, 1, 10)).toEqual({ kind: "definition", path: "m.py", line: 1, start: 0 });
    expect(lookup(decoded.shard, 1, 9)).toBeNull(); // the code-point column falls on the `;`-side gap, not on `y`
  });

  it("refuses an occurrence whose end is a code-point offset beyond the UTF-16 line", () => {
    // Line `"\u{1F600}"` has 4 UTF-16 units; an end of 5 would only be valid in a different unit and must skip the file.
    const files = snapshot({ "m.py": '"\u{1F600}"\n' });
    const engine = engineOver({
      "m.py": [{ line: 1, start: 0, end: 5, target: { kind: "abstain", reason: "no-symbol" } }],
    });
    const out = indexPySnapshot(files, engine);
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason).toEqual({ "contract-violation": 1 });
  });

  it("counts a per-file throw as a skipped file and keeps the other files", () => {
    const files = snapshot({ "a.py": "a\n", "b.py": "b\n" });
    const engine = engineOver({
      "a.py": new RangeError("cannot index: not-in-snapshot"),
      "b.py": [{ line: 1, start: 0, end: 1, target: { kind: "abstain", reason: "no-symbol" } }],
    });
    const out = indexPySnapshot(files, engine);
    expect(out.status).toBe("partial");
    expect(out.coverage.files).toMatchObject({ indexed: 1, skipped: 1, skippedByReason: { "engine-error": 1 } });
    expect((out as { shards: Map<string, Uint8Array> }).shards.has("b.py")).toBe(true);
    expect((out as { shards: Map<string, Uint8Array> }).shards.has("a.py")).toBe(false);
  });

  it("counts a target outside the contract as a skipped file (engine-error), not a guess", () => {
    const files = snapshot({ "a.py": "a\n" });
    const bad = { kind: "unavailable", reason: "malformed-path" } as unknown as NavTargetLike;
    const out = indexPySnapshot(files, engineOver({ "a.py": [{ line: 1, start: 0, end: 1, target: bad }] }));
    expect(out.status).toBe("partial");
    expect(out.coverage.files.skippedByReason).toEqual({ "engine-error": 1 });
  });

  it("lists the engine gaps it knows about", () => {
    expect(PY_OVERLAY_GAPS).toContain("occurrences-name-nodes-only");
    expect(PY_OVERLAY_GAPS).toContain("constructor-init-position-missing");
  });
});
