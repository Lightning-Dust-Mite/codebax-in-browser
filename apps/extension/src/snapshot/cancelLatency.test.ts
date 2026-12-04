// CIB-26 acceptance "cancel acknowledged within 250 ms": a LOGIC BOUND, NOT a wall-clock measurement.
//
// What this proves (deterministic, no real sleeps): once cancellation is requested, (i) the download, (ii) the gunzip stage and
// (iii) the tar parser each stop without any timer, and consume no further input chunk beyond the bound stated per case. The
// timers are faked and NEVER advanced, so if acknowledging a cancel needed a timer (a poll interval, a deadline) the awaited
// promise would never settle and the test would time out. Counts are asserted, not elapsed time.
//
// What this does NOT prove (NOT_VERIFIED): the real latency in a browser service worker or offscreen document, where inflating a
// chunk, parsing a header or scanning a file take real time on a real CPU. See docs/engineering/SNAPSHOT-CAPS.md for the
// longest synchronous stretch found (a whole-file content scan that is not polled). Also NOT covered here: the service worker
// does not yet derive an AbortSignal from the page, so SW-to-loader cancellation is a separate open gap.
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entry, repoTarball, tarball } from "../../tests/support/tarWriter";
import { loadSnapshot } from "../snapshotLoader";
import { extractTar } from "../tar";
import { extractSnapshot } from "./extract";
import { gunzipBounded } from "./gunzip";
import { makeSnapshotIdentity, type SnapshotIdentity } from "./identity";

const SHA = "a".repeat(40);
const ROOT = `r-${SHA}`;
const id = makeSnapshotIdentity({ repoId: 9, owner: "o", repo: "r", sha: SHA }) as SnapshotIdentity;
const CHUNK = 16 * 1024;

beforeEach(() => {
  // An explicit list: stream and zlib internals (setImmediate, nextTick, microtasks) keep running, timers never fire.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** A pull-only source (highWaterMark 0: nothing is read ahead) that counts every pull and runs `afterEnqueue` after each chunk. */
function countedSource(
  chunks: number,
  afterEnqueue: (pull: number) => void,
): { stream: ReadableStream<Uint8Array>; pulls: () => number } {
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls += 1;
        if (pulls > chunks) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(CHUNK));
        afterEnqueue(pulls);
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, pulls: () => pulls };
}

describe("cancel logic bound (fake timers never advanced; NOT a browser wall-clock measurement)", () => {
  it("(i) network fetch: an abort during the body read pulls no further chunk and settles as aborted", async () => {
    const FLIP = 20;
    const ctl = new AbortController();
    const source = countedSource(500, (n) => {
      if (n === FLIP) ctl.abort();
    });
    const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
      const res = new Response(source.stream);
      Object.defineProperty(res, "url", { value: String(input) });
      return res;
    }) as typeof fetch;
    const startedAt = Date.now();
    const out = await loadSnapshot(id, { fetch: { fetchFn }, signal: ctl.signal });
    expect(out).toEqual({ ok: false, reason: "aborted" });
    expect(source.pulls()).toBe(FLIP); // zero chunks pulled after the abort
    expect(Date.now()).toBe(startedAt); // the fake clock never moved: no timer was needed to acknowledge
  });

  it("(ii) gunzip: after the token turns true the stream errors as cancelled with at most one more inflated chunk", async () => {
    let cancelled = false;
    const gz = gzipSync(new Uint8Array(32 * 1024 * 1024));
    const unbounded = {
      maxOutputBytes: Number.MAX_SAFE_INTEGER,
      maxRatio: 1e9,
      ratioGraceBytes: Number.MAX_SAFE_INTEGER,
    };
    const gunzip = gunzipBounded(gz, unbounded, { isCancellationRequested: () => cancelled });
    const reader = gunzip.stream.getReader();
    let biggest = 0;
    for (let i = 0; i < 10; i++) {
      const next = await reader.read();
      if (next.done) throw new Error("input ended before the cancel point");
      biggest = Math.max(biggest, next.value.length);
    }
    const inflatedAtCancel = gunzip.inflatedBytes();
    cancelled = true;
    let readsUntilError = 0;
    let failure = "";
    for (;;) {
      try {
        const next = await reader.read();
        readsUntilError += 1;
        if (next.done) break;
      } catch (error) {
        failure = (error as Error).message;
        break;
      }
    }
    expect(failure).toBe("cancelled");
    expect(gunzip.tripped()).toBe("cancelled");
    expect(readsUntilError).toBeLessThanOrEqual(1); // the read already in flight when the flag flipped, no more
    expect(gunzip.inflatedBytes() - inflatedAtCancel).toBeLessThanOrEqual(biggest);
    expect(gunzip.inflatedBytes()).toBeLessThan(32 * 1024 * 1024); // nowhere near the whole input
  });

  it("(ii) gunzip + tar through extractSnapshot: a token that turns true mid-way stops far short of the archive", async () => {
    const big = `${"x".repeat(79)}\n`.repeat(Math.floor((2 * 1024 * 1024) / 80)); // 2 MiB, lines far under the line cap
    const gz = repoTarball(ROOT, { "big.py": big });
    let polls = 0;
    const out = await extractSnapshot(gz, id, { cancel: { isCancellationRequested: () => ++polls > 40 } });
    expect(out.status).toBe("cancelled");
    expect(out.coverage.keptFiles).toBe(0); // the large file was never completed
    expect(out.coverage.inflatedBytes).toBeLessThan(1024 * 1024); // stopped inside the 2 MiB file, not after it
  });

  it("(iii) tar parse: a token that turns true in the middle of a 2 MiB file stops at the next chunk, nothing consumed after it", async () => {
    const FLIP = 50;
    const body = new Uint8Array(2 * 1024 * 1024).fill(65);
    const archive = tarball([entry({ name: "r/a.py", body })]);
    let flipped = false;
    let at = 0;
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          if (at >= archive.length) {
            controller.close();
            return;
          }
          controller.enqueue(archive.subarray(at, at + CHUNK));
          at += CHUNK;
          if (pulls === FLIP) flipped = true;
        },
      },
      { highWaterMark: 0 },
    );
    const result = await extractTar(stream, { cancel: { isCancellationRequested: () => flipped } });
    expect(result.stopReason).toBe("aborted");
    expect(result.files.size).toBe(0); // the cancelled entry is not kept
    expect(pulls).toBe(FLIP); // zero chunks pulled after the flip
    expect(result.streamBytes).toBe((FLIP - 1) * CHUNK); // the chunk that arrived with the flip was not consumed
  });
});
