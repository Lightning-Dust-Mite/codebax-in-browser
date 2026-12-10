// CIB-26 acceptance "cancel acknowledged within 250 ms": a LOGIC BOUND, NOT a wall-clock measurement.
//
// What this proves (deterministic, no real sleeps): once cancellation is requested, (i) the download, (ii) the gunzip stage and
// (iii) the tar parser each stop without any timer, and consume no further input chunk beyond the bound stated per case. The
// timers are faked and NEVER advanced, so if acknowledging a cancel needed a timer (a poll interval, a deadline) the awaited
// promise would never settle and the test would time out. Counts are asserted, not elapsed time.
//
// What this does NOT prove (NOT_VERIFIED): the real latency in a browser service worker or offscreen document, where inflating a
// chunk, parsing a header or scanning a file take real time on a real CPU. See docs/engineering/SNAPSHOT-CAPS.md for the
// remaining synchronous stretch (one 64 KiB content-scan slice between polls). Also NOT covered here: the index-job path
// (sw/indexRegistry.ts to loadSnapshot) is covered in sw/cancelComposition.test.ts; only the older one-shot
// swHandler.handleMessage load still runs with no AbortSignal (DEFERRED).
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entry, repoTarball, tarball } from "../../tests/support/tarWriter";
import { loadSnapshot } from "../snapshotLoader";
import { contentVerdictCooperative, extractTar, SCAN_SLICE_BYTES } from "../tar";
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

  it("(iv) content scan: a token that turns true mid-scan of a 4 MiB file stops at the next slice, aborted and nothing kept", async () => {
    // Every line just under maxLineBytes, so the whole-file scan could not exit early: the worst case for the unpolled stretch.
    const line = `${"x".repeat(99_999)}\n`;
    const body = new Uint8Array(4 * 1024 * 1024);
    for (let at = 0; at < body.length; at += line.length)
      body.set(new TextEncoder().encode(line).subarray(0, body.length - at), at);
    const slices = Math.ceil(body.length / SCAN_SLICE_BYTES);

    // Unit bound: the predicate is polled once per slice; after it turns true exactly one poll happens, no further slice is scanned.
    const FLIP = 20;
    let polls = 0;
    let pollsAfterFlip = 0;
    const verdict = await contentVerdictCooperative(body, 100_000, () => {
      polls += 1;
      if (polls > FLIP) pollsAfterFlip += 1;
      return polls > FLIP;
    });
    expect(verdict).toBe("aborted");
    expect(polls).toBe(FLIP + 1);
    expect(pollsAfterFlip).toBe(1);
    expect(FLIP + 1).toBeLessThan(slices); // it stopped inside the file, not after it
    expect(await contentVerdictCooperative(body, 100_000, () => false)).toBe("ok");

    // Through extractTar: count the polls of an uncancelled run, then flip the token a few slices before the scan would end.
    const archive = tarball([entry({ name: "r/big.py", body })]);
    const run = async (
      flipAfter: number,
    ): Promise<{ result: Awaited<ReturnType<typeof extractTar>>; polls: number }> => {
      let n = 0;
      const result = await extractTar(streamFrom(archive), {
        cancel: { isCancellationRequested: () => ++n > flipAfter },
      });
      return { result, polls: n };
    };
    const clean = await run(Number.MAX_SAFE_INTEGER);
    expect(clean.result.files.size).toBe(1);
    const cancelled = await run(clean.polls - 40); // inside the scan: ~64 of the last polls are slice polls, a handful follow it
    expect(cancelled.result.stopReason).toBe("aborted");
    expect(cancelled.result.files.size).toBe(0);
    expect(cancelled.polls).toBeLessThanOrEqual(clean.polls - 40 + 1); // at most one poll after the flip
  });
});

describe("cancel delivered as a message (the production shape)", () => {
  it("(v) content scan: a token set by a queued message handler is only observed because the scan yields between slices", async () => {
    // offscreenHandler sets `state.cancelled` from a message handler; a synchronous scan could never see it. Here the handler is
    // queued on a MessageChannel at slice FLIP, so it runs only if the scan yields an event-loop turn. Without the yield the
    // scan finishes uncancelled ("ok") and this test fails.
    const body = new Uint8Array(4 * 1024 * 1024).fill(0x78);
    for (let at = 99_999; at < body.length; at += 100_000) body[at] = 0x0a;
    const FLIP = 10;
    const channel = new MessageChannel();
    let cancelled = false;
    channel.port1.onmessage = () => {
      cancelled = true;
    };
    let polls = 0;
    const verdict = await contentVerdictCooperative(body, 100_000, () => {
      polls += 1;
      if (polls === FLIP) channel.port2.postMessage("cancel");
      return cancelled;
    });
    channel.port1.close();
    expect(verdict).toBe("aborted");
    expect(polls).toBeLessThanOrEqual(FLIP + 2); // the message turn runs at the next yield; at most a slice or two later
    expect(polls).toBeLessThan(Math.ceil(body.length / SCAN_SLICE_BYTES));
  });
});

function streamFrom(archive: Uint8Array): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (at >= archive.length) {
          controller.close();
          return;
        }
        controller.enqueue(archive.subarray(at, at + CHUNK));
        at += CHUNK;
      },
    },
    { highWaterMark: 0 },
  );
}
