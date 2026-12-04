// CIB-26 per-phase time budgets: download, decompress/untar, per-file scan. Every budget is tested at cap-1, cap and cap+1 on an
// INJECTED clock (no real sleeps, no wall-clock dependence), plus the typed outcome each one produces. The index-build budget is tested next to the
// indexer (indexer/ts/indexBudget.test.ts).
//
// Mutation check (derived by hand, not run): deleting the `expired()` call in snapshotLoader.readAll fails the download cases at
// cap+1; deleting the `now() > deadline` check in tar.ts Source.fill fails the extraction cases at cap+1; deleting the budget
// test in contentVerdictCooperative fails the scan cases past the budget; passing no `now` from snapshotLoader to
// extractSnapshot fails the loader wiring case. Each is a different test, so one removal cannot hide behind another.
//
// NOT_VERIFIED: real wall-clock behaviour in a browser; these are logic bounds on a fake clock.
import { describe, expect, it } from "vitest";
import { entry, gzip, pax, repoTarball, tarball } from "../tests/support/tarWriter";
import { type Clock, DEFAULT_PHASE_BUDGETS, usableMillis } from "./phaseBudgets";
import { extractSnapshot } from "./snapshot/extract";
import { makeSnapshotIdentity, type SnapshotIdentity } from "./snapshot/identity";
import { loadSnapshot } from "./snapshotLoader";
import { contentVerdictCooperative, extractTar, SCAN_SLICE_BYTES } from "./tar";

const SHA = "a".repeat(40);
const ROOT = `r-${SHA}`;
const id = makeSnapshotIdentity({ repoId: 9, owner: "o", repo: "r", sha: SHA }) as SnapshotIdentity;
const BUDGET = 1000;
const AROUND = [-1, 0, 1] as const; // cap-1, cap, cap+1

/** Reads 0 on the first call (the phase start), `reading` on every later call: elapsed time is exactly `reading`. */
function elapsedClock(reading: number): Clock {
  let calls = 0;
  return () => (calls++ === 0 ? 0 : reading);
}

/** A 200 codeload response whose body is the given chunks, one per pull. */
function chunked(chunks: readonly Uint8Array[]): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    let at = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const next = chunks[at++];
          if (next === undefined) controller.close();
          else controller.enqueue(next);
        },
      },
      { highWaterMark: 0 },
    );
    const res = new Response(body, { status: 200 });
    Object.defineProperty(res, "url", { value: String(input) });
    return res;
  }) as typeof fetch;
}

describe("usableMillis", () => {
  it("keeps a finite positive override and falls back for anything else", () => {
    expect(usableMillis(5, 9)).toBe(5);
    for (const bad of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(usableMillis(bad, 9)).toBe(9);
  });
});

describe("download budget (loadSnapshot, injected clock)", () => {
  const gz = repoTarball(ROOT, { "a.py": "x = 1\n" });
  const half = Math.floor(gz.length / 2);
  const body = chunked([gz.subarray(0, half), gz.subarray(half)]);

  for (const delta of AROUND) {
    it(`elapsed = budget ${delta >= 0 ? "+" : ""}${delta} ms: ${delta > 0 ? "timeout" : "admitted"}`, async () => {
      const out = await loadSnapshot(id, {
        fetch: { fetchFn: body },
        limits: { maxMillis: BUDGET },
        now: elapsedClock(BUDGET + delta),
      });
      if (delta > 0) expect(out).toEqual({ ok: false, reason: "timeout" });
      else expect(out.ok).toBe(true);
    });
  }

  it("the refusal carries no URL, path or repository text", async () => {
    const out = await loadSnapshot(id, {
      fetch: { fetchFn: body },
      limits: { maxMillis: BUDGET },
      now: elapsedClock(BUDGET + 1),
    });
    expect(Object.keys(out).sort()).toEqual(["ok", "reason"]);
    expect(JSON.stringify(out)).not.toMatch(/codeload|github|\/o\/r|a\.py/);
  });
});

describe("extraction budget (extractTar, injected clock flipped between chunks)", () => {
  // Two small files, 512-byte chunks. The clock reads 0 until the first chunk has been delivered, then budget + delta.
  const archive = tarball([entry({ name: `${ROOT}/a.py`, body: "1" }), entry({ name: `${ROOT}/b.py`, body: "2" })]);
  function stream(setClock: () => void): ReadableStream<Uint8Array> {
    let at = 0;
    return new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (at >= archive.length) return controller.close();
          controller.enqueue(archive.subarray(at, at + 512));
          at += 512;
          setClock();
        },
      },
      { highWaterMark: 0 },
    );
  }

  for (const delta of AROUND) {
    it(`elapsed = budget ${delta >= 0 ? "+" : ""}${delta} ms: ${delta > 0 ? "stops with timeout" : "completes"}`, async () => {
      let t = 0;
      const r = await extractTar(
        stream(() => {
          t = BUDGET + delta;
        }),
        { limits: { maxMillis: BUDGET }, now: () => t },
      );
      if (delta > 0) expect(r).toMatchObject({ complete: false, stopReason: "timeout" });
      else expect(r).toMatchObject({ complete: true });
      if (delta <= 0) expect([...r.files.keys()]).toEqual(["a.py", "b.py"]);
    });
  }
});

describe("extraction budget (extractSnapshot and loadSnapshot outcomes)", () => {
  const gz = repoTarball(ROOT, { "a.py": "x = 1\n" });

  for (const delta of AROUND) {
    it(`extractSnapshot, elapsed = budget ${delta >= 0 ? "+" : ""}${delta} ms: ${delta > 0 ? "partial, timedOut, nothing kept" : "complete"}`, async () => {
      const out = await extractSnapshot(gz, id, { limits: { maxMillis: BUDGET }, now: elapsedClock(BUDGET + delta) });
      if (delta > 0) {
        expect(out.status).toBe("partial");
        if (out.status === "partial") {
          expect(out.coverage.limits.timedOut).toBe(true);
          expect(out.files.size).toBe(0);
        }
      } else expect(out.status).toBe("complete");
    });
  }

  it("loadSnapshot hands its injected clock to the extractor and reports extract-timeout (call order: start, chunk, deadline, fills)", async () => {
    // One chunk, so the clock is read once for the download start, once for that chunk, once for the extraction deadline, and then
    // for every fill. It stays 0 through the deadline and jumps past the extraction budget afterwards.
    let calls = 0;
    const now: Clock = () => (calls++ < 3 ? 0 : BUDGET + 1);
    const out = await loadSnapshot(id, { fetch: { fetchFn: chunked([gz]) }, limits: { maxMillis: BUDGET }, now });
    expect(out).toEqual({ ok: false, reason: "extract-timeout" });
  });

  it("the same load with a clock that never advances succeeds", async () => {
    const out = await loadSnapshot(id, {
      fetch: { fetchFn: chunked([gz]) },
      limits: { maxMillis: BUDGET },
      now: () => 0,
    });
    expect(out.ok).toBe(true);
  });
});

describe("per-file scan budget", () => {
  const SLICE = 1024;
  const SLICES = 4;
  const text = new TextEncoder().encode("ab\n".repeat((SLICE * SLICES) / 3 + 1)).subarray(0, SLICE * SLICES);

  for (const delta of AROUND) {
    it(`contentVerdictCooperative, elapsed = budget ${delta >= 0 ? "+" : ""}${delta} ms: ${delta > 0 ? "scan-timeout" : "ok"}`, async () => {
      const verdict = await contentVerdictCooperative(text, 100_000, undefined, SLICE, {
        now: elapsedClock(BUDGET + delta),
        millis: BUDGET,
      });
      expect(verdict).toBe(delta > 0 ? "scan-timeout" : "ok");
    });
  }

  it("a cancel poll wins over an exhausted budget, and a file of one slice is not time-checked", async () => {
    const over = elapsedClock(BUDGET + 1);
    expect(await contentVerdictCooperative(text, 100_000, () => true, SLICE, { now: over, millis: BUDGET })).toBe(
      "aborted",
    );
    expect(
      await contentVerdictCooperative(text.subarray(0, SLICE), 100_000, undefined, SLICE, {
        now: elapsedClock(BUDGET + 1),
        millis: BUDGET,
      }),
    ).toBe("ok");
  });

  // A clock that ticks 1 ms per read: the scan of S slices reads it once at the start and once per slice, so slice j sees j + 1 ms.
  // A budget of M ms therefore stops a file of S slices exactly when S > M, i.e. S - 1 stops it, S and S + 1 admit it.
  const FILE_SLICES = 4;
  const file = new TextEncoder()
    .encode("ab\n".repeat((SCAN_SLICE_BYTES * FILE_SLICES) / 3 + 1))
    .subarray(0, SCAN_SLICE_BYTES * FILE_SLICES);
  const archive = (): Uint8Array => tarball([entry({ name: `${ROOT}/big.py`, body: file })]);
  const ticking = (): Clock => {
    let n = 0;
    return () => ++n;
  };
  const stream = (): ReadableStream<Uint8Array> => {
    const bytes = archive();
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
  };

  for (const [label, ms, dropped] of [
    ["cap-1", FILE_SLICES - 1, true],
    ["cap", FILE_SLICES, false],
    ["cap+1", FILE_SLICES + 1, false],
  ] as const) {
    it(`extractTar, a ${FILE_SLICES}-slice file at maxScanMillis = ${label}: ${dropped ? "dropped as scan-timeout" : "kept"}`, async () => {
      const r = await extractTar(stream(), {
        limits: { maxScanMillis: ms },
        now: ticking(),
        accept: () => true,
      });
      expect(r.skippedCounts["scan-timeout"]).toBe(dropped ? 1 : undefined);
      expect(r.files.has("big.py")).toBe(!dropped);
    });
  }

  it("extractSnapshot reports the dropped file as a partial snapshot, never complete", async () => {
    const gz = gzip(archive());
    const out = await extractSnapshot(gz, id, { limits: { maxScanMillis: FILE_SLICES - 1 }, now: ticking() });
    expect(out.status).toBe("partial");
    if (out.status === "partial") {
      expect(out.coverage.droppedByReason).toEqual({ "scan-timeout": 1 });
      expect(out.files.size).toBe(0);
    }
  });
});

describe("path cap and the wrapper directory name (recorded behaviour, not a change)", () => {
  // `normalizePath` compares the RAW path, wrapper directory included, with maxPathBytes (1024). The wrapper is `<repo>-<sha>`:
  // 42 bytes for repo "r", so 1024 - 42 - 1 = 981 bytes remain for the repository-relative path; a longer repo name leaves fewer.
  const room = 1024 - ROOT.length - 1;
  const rel = (n: number): string => `${"a".repeat(n - 3)}.py`;
  const run = (n: number) =>
    extractSnapshot(
      gzip(
        tarball([
          entry({ name: `${ROOT}/ok.py`, body: "1" }),
          pax({ path: `${ROOT}/${rel(n)}` }),
          entry({ name: "x", body: "2" }),
        ]),
      ),
      id,
    );

  for (const [label, n, kept] of [
    ["cap-1", room - 1, true],
    ["cap", room, true],
    ["cap+1", room + 1, false],
  ] as const) {
    it(`a relative path of ${label} (${n} bytes under a ${ROOT.length}-byte wrapper) is ${kept ? "kept" : "dropped as path-too-long"}`, async () => {
      const out = await run(n);
      if (out.status === "refused" || out.status === "cancelled") throw new Error(out.status);
      expect(out.files.has(rel(n))).toBe(kept);
      expect(out.coverage.droppedByReason["path-too-long"]).toBe(kept ? undefined : 1);
      expect(out.status).toBe(kept ? "complete" : "partial");
    });
  }
});

describe("a non-positive time budget never disables or instantly expires a phase (same rule as usableMillis)", () => {
  const ticking = (): Clock => {
    let n = 0;
    return () => ++n;
  };
  const big = new TextEncoder().encode("ab\n".repeat((SCAN_SLICE_BYTES * 4) / 3 + 1)).subarray(0, SCAN_SLICE_BYTES * 4);
  const archive = tarball([entry({ name: `${ROOT}/big.py`, body: big })]);
  const stream = (): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(archive);
        controller.close();
      },
    });

  for (const bad of [0, -1]) {
    it(`extractTar: maxMillis ${bad} and maxScanMillis ${bad} fall back to the defaults`, async () => {
      const r = await extractTar(stream(), { limits: { maxMillis: bad, maxScanMillis: bad }, now: ticking() });
      expect(r.stopReason).toBeUndefined();
      expect(r.skippedCounts["scan-timeout"]).toBeUndefined();
      expect(r.files.has("big.py")).toBe(true);
    });

    it(`extractSnapshot: maxMillis ${bad} and maxScanMillis ${bad} fall back to the defaults`, async () => {
      const out = await extractSnapshot(gzip(archive), id, {
        limits: { maxMillis: bad, maxScanMillis: bad },
        now: ticking(),
      });
      expect(out.status).toBe("complete");
    });
  }
});

describe("default budgets are explicit finite positive numbers", () => {
  it("every phase has a budget", () => {
    expect(Object.keys(DEFAULT_PHASE_BUDGETS).sort()).toEqual([
      "downloadMillis",
      "extractMillis",
      "fileScanMillis",
      "indexBuildMillis",
    ]);
    for (const v of Object.values(DEFAULT_PHASE_BUDGETS)) expect(Number.isFinite(v) && v > 0).toBe(true);
  });
});
