import { describe, expect, it } from "vitest";
import { LIMITS } from "../../analyzer/protocol";
import type { NavOccurrenceLike } from "./navAdapter";
import { type PyWorkerGlobals, type PyWorkerScope, startPyWorker } from "./workerEntry";
import { parsePyWorkerReply } from "./workerRunner";

const enc = new TextEncoder();
const abstain: NavOccurrenceLike = { line: 1, start: 0, end: 1, target: { kind: "abstain", reason: "no-symbol" } };
const file = (path: string, text = "a\n") => ({ path, bytes: enc.encode(text) });
const request = (over: Record<string, unknown> = {}) => ({
  type: "index",
  token: 7,
  files: [file("a.py"), file("b.py", "b\n")],
  ...over,
});

type Seen = { repo: ReadonlyMap<string, string>; stdlib: ReadonlyMap<string, string> };
function goodGlobals(seen: Seen[] = []): PyWorkerGlobals {
  return {
    engine: {
      createCodebaxEngine: (input: Seen) => {
        seen.push(input);
        return { occurrences: () => [abstain] };
      },
    },
    stdlib: { VERSIONS: "builtins: 3.0-\n", "builtins.pyi": "class int: ...\n" },
  };
}

function harness(load: () => PyWorkerGlobals) {
  const posted: { message: unknown; transfer: ArrayBuffer[] }[] = [];
  const scope: PyWorkerScope = {
    onmessage: null,
    postMessage: (message, transfer) => posted.push({ message, transfer }),
  };
  let loads = 0;
  startPyWorker(scope, () => {
    loads++;
    return load();
  });
  const send = (data: unknown): void => {
    if (scope.onmessage === null) throw new Error("no handler installed");
    scope.onmessage({ data });
  };
  return { posted, send, loads: () => loads };
}

describe("startPyWorker", () => {
  it("answers a valid request with the token echoed and each shard buffer transferred once", () => {
    const h = harness(() => goodGlobals());
    h.send(request({ token: 41 }));
    expect(h.posted).toHaveLength(1);
    const { message, transfer } = h.posted[0] as (typeof h.posted)[number];
    const reply = parsePyWorkerReply(message);
    expect(reply).not.toBeNull();
    expect(reply?.token).toBe(41);
    expect(reply?.outcome.status).toBe("complete");
    const shardBuffers = [...(reply?.outcome.shards.values() ?? [])].map((b) => b.buffer);
    expect(shardBuffers).toHaveLength(2);
    expect(transfer).toHaveLength(2);
    expect(new Set(transfer).size).toBe(2);
    for (const buf of shardBuffers) {
      expect(buf).toBeInstanceOf(ArrayBuffer);
      expect(transfer).toContain(buf);
    }
  });

  it("hands the engine factory the snapshot text and the stdlib as a Map built from the global", () => {
    const seen: Seen[] = [];
    const h = harness(() => goodGlobals(seen));
    h.send(request());
    expect(seen).toHaveLength(1);
    const input = seen[0] as Seen;
    expect(input.repo).toBeInstanceOf(Map);
    expect([...input.repo.keys()]).toEqual(["a.py", "b.py"]);
    expect(input.stdlib).toBeInstanceOf(Map);
    expect(input.stdlib.get("VERSIONS")).toBe("builtins: 3.0-\n");
    expect(input.stdlib.get("builtins.pyi")).toBe("class int: ...\n");
  });

  it("calls load once, only after the first message, and reuses the stdlib Map", () => {
    const seen: Seen[] = [];
    const h = harness(() => goodGlobals(seen));
    expect(h.loads()).toBe(0);
    h.send(request({ token: 1 }));
    h.send(request({ token: 2 }));
    h.send(request({ token: 3 }));
    expect(h.loads()).toBe(1);
    expect(h.posted).toHaveLength(3);
    expect(seen).toHaveLength(3);
    expect(seen[1]?.stdlib).toBe(seen[0]?.stdlib);
    expect(h.posted.map((p) => (p.message as { token: number }).token)).toEqual([1, 2, 3]);
  });

  it("lets the overlay's RangeError propagate and posts nothing", () => {
    const h = harness(() => ({
      engine: {
        createCodebaxEngine: () => {
          throw new RangeError("invalid snapshot");
        },
      },
      stdlib: { VERSIONS: "" },
    }));
    expect(() => h.send(request())).toThrow(RangeError);
    expect(h.posted).toHaveLength(0);
  });

  describe("malformed requests throw and post nothing", () => {
    const cases: [string, unknown][] = [
      ["not an object", "index"],
      ["null", null],
      ["an array", []],
      ["missing token", { type: "index", files: [] }],
      ["missing type", { token: 1, files: [] }],
      ["unknown type", request({ type: "cancel" })],
      ["extra key", request({ extra: 1 })],
      ["non-integer token", request({ token: 1.5 })],
      ["string token", request({ token: "7" })],
      ["NaN token", request({ token: Number.NaN })],
      ["unsafe-integer token", request({ token: 2 ** 53 })],
      ["negative token", request({ token: -1 })],
      ["files not an array", request({ files: new Map() })],
      ["file entry not an object", request({ files: ["a.py"] })],
      ["file entry with extra key", request({ files: [{ ...file("a.py"), extra: 1 }] })],
      ["path not a string", request({ files: [{ path: 1, bytes: new Uint8Array(1) }] })],
      ["empty path", request({ files: [file("")] })],
      ["traversal path", request({ files: [file("../a.py")] })],
      ["absolute path", request({ files: [file("/a.py")] })],
      ["backslash path", request({ files: [file("a\\b.py")] })],
      ["duplicate path", request({ files: [file("a.py"), file("a.py")] })],
      ["bytes not a Uint8Array", request({ files: [{ path: "a.py", bytes: [1, 2] }] })],
      ["bytes an ArrayBuffer", request({ files: [{ path: "a.py", bytes: new ArrayBuffer(2) }] })],
      [
        "SharedArrayBuffer-backed bytes",
        request({ files: [{ path: "a.py", bytes: new Uint8Array(new SharedArrayBuffer(2)) }] }),
      ],
    ];
    for (const [name, data] of cases) {
      it(name, () => {
        const h = harness(() => goodGlobals());
        expect(() => h.send(data)).toThrow(TypeError);
        expect(h.posted).toHaveLength(0);
      });
    }

    it("rejects more than LIMITS.maxFiles files", () => {
      const files = Array.from({ length: LIMITS.maxFiles + 1 }, (_, i) => file(`f${i}.py`, ""));
      const h = harness(() => goodGlobals());
      expect(() => h.send(request({ files }))).toThrow(TypeError);
      expect(h.posted).toHaveLength(0);
    });

    it("rejects a total size above LIMITS.maxTotalBytes", () => {
      const big = new Uint8Array(1);
      Object.defineProperty(big, "byteLength", { value: LIMITS.maxTotalBytes + 1 });
      const h = harness(() => goodGlobals());
      expect(() => h.send(request({ files: [{ path: "a.py", bytes: big }] }))).toThrow(TypeError);
      expect(h.posted).toHaveLength(0);
    });

    it("accepts a token of LIMITS.maxCount and rejects one above it", () => {
      const h = harness(() => goodGlobals());
      h.send(request({ token: LIMITS.maxCount }));
      expect(((h.posted[0] as (typeof h.posted)[number]).message as { token: number }).token).toBe(LIMITS.maxCount);
      expect(() => h.send(request({ token: LIMITS.maxCount + 1 }))).toThrow(TypeError);
      expect(h.posted).toHaveLength(1);
    });

    it("leaves case-only path collisions to the overlay, whose RangeError propagates", () => {
      // Mirrors the overlay's validateSnapshotKeys: the entry only checks each path alone.
      const h = harness(() => ({
        engine: {
          createCodebaxEngine: ({ repo }: Seen) => {
            const lower = new Set([...repo.keys()].map((k) => k.toLowerCase()));
            if (lower.size !== repo.size) throw new RangeError("case-only collision");
            return { occurrences: () => [abstain] };
          },
        },
        stdlib: { VERSIONS: "" },
      }));
      expect(() => h.send(request({ files: [file("A.py"), file("a.py")] }))).toThrow(RangeError);
      expect(h.posted).toHaveLength(0);
    });

    it("does not poison the worker: a valid request after a malformed one is answered", () => {
      const h = harness(() => goodGlobals());
      expect(() => h.send(request({ token: "x" }))).toThrow(TypeError);
      h.send(request({ token: 9 }));
      expect(h.posted).toHaveLength(1);
      expect(h.loads()).toBe(1);
    });
  });

  describe("invalid globals throw and post nothing", () => {
    const stdlib = { VERSIONS: "" };
    const engines: [string, unknown][] = [
      ["engine missing", undefined],
      ["engine null", null],
      ["engine a string", "engine"],
      ["createCodebaxEngine missing", {}],
      ["createCodebaxEngine not a function", { createCodebaxEngine: 1 }],
    ];
    for (const [name, engine] of engines) {
      it(name, () => {
        const h = harness(() => ({ engine, stdlib }));
        expect(() => h.send(request())).toThrow(TypeError);
        expect(h.posted).toHaveLength(0);
      });
    }

    const okEngine = { createCodebaxEngine: () => ({ occurrences: () => [abstain] }) };
    const stdlibs: [string, unknown][] = [
      ["stdlib missing", undefined],
      ["stdlib null", null],
      ["stdlib an array", ["VERSIONS"]],
      ["stdlib a Map", new Map([["VERSIONS", ""]])],
      ["stdlib a class instance", new (class Stdlib {})()],
      ["stdlib value not a string", { VERSIONS: "", "a.pyi": 1 }],
      ["stdlib without VERSIONS", { "builtins.pyi": "" }],
    ];
    for (const [name, bad] of stdlibs) {
      it(name, () => {
        const h = harness(() => ({ engine: okEngine, stdlib: bad }));
        expect(() => h.send(request())).toThrow(TypeError);
        expect(h.posted).toHaveLength(0);
      });
    }

    it("throws when load itself throws", () => {
      const h = harness(() => {
        throw new Error("bundle missing");
      });
      expect(() => h.send(request())).toThrow("bundle missing");
    });
  });

  it("remembers a failed load: load is not retried and every later message rethrows the same error", () => {
    let attempt = 0;
    const failure = new Error("bundle missing");
    const h = harness(() => {
      attempt++;
      if (attempt === 1) throw failure;
      return goodGlobals();
    });
    let first: unknown;
    let second: unknown;
    try {
      h.send(request());
    } catch (e) {
      first = e;
    }
    try {
      h.send(request());
    } catch (e) {
      second = e;
    }
    expect(first).toBe(failure);
    expect(second).toBe(failure);
    expect(h.loads()).toBe(1);
    expect(h.posted).toHaveLength(0);
  });
});
