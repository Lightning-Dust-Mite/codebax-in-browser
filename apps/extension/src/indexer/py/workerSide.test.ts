import { describe, expect, it } from "vitest";
import { decodeShard, lookup } from "../../defShard";
import type { NavOccurrenceLike } from "./navAdapter";
import { parsePyWorkerReply } from "./workerRunner";
import { PY_OVERLAY_ENGINE, runPyWorkerRequest, shardTransferList } from "./workerSide";

const enc = new TextEncoder();
const request = (files: Record<string, Uint8Array | string>) => ({
  type: "index" as const,
  token: 7,
  files: Object.entries(files).map(([path, v]) => ({ path, bytes: typeof v === "string" ? enc.encode(v) : v })),
});
const abstain: NavOccurrenceLike = { line: 1, start: 0, end: 1, target: { kind: "abstain", reason: "no-symbol" } };

describe("runPyWorkerRequest", () => {
  it("hands the overlay only valid UTF-8 Python files and answers with a reply the runner accepts", () => {
    let seen: ReadonlyMap<string, string> | null = null;
    const reply = runPyWorkerRequest(
      request({ "a.py": "a\n", "b.pyi": "b\n", "notes.md": "x", "bad.py": new Uint8Array([0xff, 0xfe]) }),
      (repo) => {
        seen = repo;
        return { occurrences: () => [abstain] };
      },
    );
    expect([...(seen as unknown as ReadonlyMap<string, string>).keys()]).toEqual(["a.py", "b.pyi"]);
    expect(reply.token).toBe(7);
    expect(reply.outcome.coverage.engine).toEqual(PY_OVERLAY_ENGINE);
    // bad.py is counted as skipped (not-utf8), so the outcome is partial, never complete.
    expect(reply.outcome.status).toBe("partial");
    expect(reply.outcome.coverage.files.skippedByReason).toEqual({ "not-utf8": 1 });
    expect(parsePyWorkerReply(reply)).not.toBeNull();
    const shard = decodeShard(reply.outcome.shards.get("a.py") as Uint8Array, "a.py");
    expect(shard.ok && lookup(shard.shard, 1, 0)).toEqual({ kind: "abstain" });
  });

  it("lets an overlay refusal propagate to the worker entry", () => {
    expect(() =>
      runPyWorkerRequest(request({ "a.py": "a\n" }), () => {
        throw new RangeError("invalid snapshot");
      }),
    ).toThrow(RangeError);
  });

  it("lists each shard buffer once for the worker's own transfer", () => {
    const reply = runPyWorkerRequest(request({ "a.py": "a\n", "b.py": "b\n" }), () => ({
      occurrences: () => [abstain],
    }));
    const list = shardTransferList(reply);
    expect(list).toHaveLength(2);
    expect(new Set(list).size).toBe(2);
  });
});

describe("shardTransferList buffer identity", () => {
  it("lists a buffer once when several shards are views over it, and skips shared buffers", () => {
    const one = new Uint8Array([1, 2, 3, 4]);
    const reply = {
      type: "outcome" as const,
      token: 1,
      outcome: {
        status: "complete" as const,
        shards: new Map<string, Uint8Array>([
          ["a.py", one.subarray(0, 2)],
          ["b.py", one.subarray(2)],
          ["c.py", new Uint8Array(new SharedArrayBuffer(2))],
        ]),
        coverage: runPyWorkerRequest(request({ "a.py": "a\n" }), () => ({ occurrences: () => [] })).outcome.coverage,
      },
    };
    expect(shardTransferList(reply)).toEqual([one.buffer]);
  });
});
