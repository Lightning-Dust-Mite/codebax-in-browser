// CIB-26 acceptance "numeric caps set and recorded": every numeric cap of the snapshot fetch and extraction path is pinned to
// the value recorded in docs/engineering/SNAPSHOT-CAPS.md. Changing a cap without the doc (or the reverse) fails here, so the
// code and the record cannot drift apart silently. Enforcement of each cap (an archive past a LOWERED cap is stopped) is tested
// next to the code; this file pins the DEFAULT values and the two defaults that are not exported.
//
// NOT_VERIFIED: that these values suit real repositories. They are ceilings chosen by the implementation, checked on synthetic
// fixtures only.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { repoTarball } from "../../tests/support/tarWriter";
import { MAX_PATH_BYTES } from "../defShard";
import { fetchSnapshotTar } from "../fetcher";
import { DEFAULT_PHASE_BUDGETS } from "../phaseBudgets";
import { loadSnapshot } from "../snapshotLoader";
import { DEFAULT_LIMITS as TAR_DEFAULT_LIMITS } from "../tar";
import { DEFAULT_EXTRACT_LIMITS } from "./extract";
import { DEFAULT_GUNZIP_LIMITS } from "./gunzip";
import { makeSnapshotIdentity, type SnapshotIdentity } from "./identity";

const SHA = "a".repeat(40);
const ROOT = `r-${SHA}`;
const id = makeSnapshotIdentity({ repoId: 9, owner: "o", repo: "r", sha: SHA }) as SnapshotIdentity;

/** A 200 response from codeload that DECLARES `contentLength` (the header is advisory: the body is small). */
function declaring(contentLength: number, body: Uint8Array): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const res = new Response(new Blob([body as BlobPart]), { headers: { "content-length": String(contentLength) } });
    Object.defineProperty(res, "url", { value: String(input) });
    return res;
  }) as typeof fetch;
}

const notFound: typeof fetch = (async (input: Parameters<typeof fetch>[0]) => {
  const res = new Response(null, { status: 404 });
  Object.defineProperty(res, "url", { value: String(input) });
  return res;
}) as typeof fetch;

// The caps that have no export. Each value is proved by a behaviour test below, so a literal here cannot lie.
const NOT_EXPORTED = {
  DEFAULT_MAX_COMPRESSED: 64_000_000,
  DEFAULT_FETCH_MAX_COMPRESSED: 200_000_000,
  DEFAULT_DOWNLOAD_MILLIS: 120_000,
} as const;

function codeValues(): Record<string, number> {
  const out: Record<string, number> = { ...NOT_EXPORTED, MAX_PATH_BYTES };
  for (const [k, v] of Object.entries(DEFAULT_GUNZIP_LIMITS)) out[`DEFAULT_GUNZIP_LIMITS.${k}`] = v;
  for (const [k, v] of Object.entries(DEFAULT_EXTRACT_LIMITS)) out[`DEFAULT_EXTRACT_LIMITS.${k}`] = v;
  for (const [k, v] of Object.entries(DEFAULT_PHASE_BUDGETS)) out[`DEFAULT_PHASE_BUDGETS.${k}`] = v;
  for (const [k, v] of Object.entries(TAR_DEFAULT_LIMITS)) out[`TAR_DEFAULT_LIMITS.${k}`] = v;
  return out;
}

/** Every `| \`name\` | <integer> |` row of the doc: the machine-readable value column. */
function docValues(): Record<string, number> {
  const text = readFileSync(new URL("../../../../docs/engineering/SNAPSHOT-CAPS.md", import.meta.url), "utf8");
  const out: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const m = /^\| `([A-Za-z_.]+)` \| (\d+) \|/.exec(line);
    if (m?.[1] === undefined || m[2] === undefined) continue;
    if (out[m[1]] !== undefined) throw new Error(`duplicate row for ${m[1]}`);
    out[m[1]] = Number(m[2]);
  }
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("numeric caps: exact default values", () => {
  it("DEFAULT_EXTRACT_LIMITS (production extraction caps)", () => {
    expect(DEFAULT_EXTRACT_LIMITS).toEqual({
      maxEntries: 100_000,
      maxFileBytes: 4_194_304,
      maxKeptBytes: 134_217_728,
      maxInflatedBytes: 268_435_456,
      maxRatio: 200,
      maxDepth: 40,
      maxPathBytes: 1024,
      maxMillis: 120_000,
      maxScanMillis: 2_000,
      maxLineBytes: 100_000,
    });
  });

  it("DEFAULT_GUNZIP_LIMITS (decompression-bomb caps)", () => {
    expect(DEFAULT_GUNZIP_LIMITS).toEqual({
      maxOutputBytes: 268_435_456,
      maxRatio: 200,
      ratioGraceBytes: 4_194_304,
    });
  });

  it("the extractor's inflate and ratio caps are the gunzip caps, and its path cap is the shard path cap", () => {
    expect(DEFAULT_EXTRACT_LIMITS.maxInflatedBytes).toBe(DEFAULT_GUNZIP_LIMITS.maxOutputBytes);
    expect(DEFAULT_EXTRACT_LIMITS.maxRatio).toBe(DEFAULT_GUNZIP_LIMITS.maxRatio);
    expect(DEFAULT_EXTRACT_LIMITS.maxPathBytes).toBe(MAX_PATH_BYTES);
    expect(MAX_PATH_BYTES).toBe(1024);
  });

  it("extractTar's own defaults, which differ from production for entries, file bytes and kept bytes", () => {
    expect(TAR_DEFAULT_LIMITS).toEqual({
      maxEntries: 200_000,
      maxFileBytes: 5_000_000,
      maxKeptBytes: 300_000_000,
      maxStreamBytes: 1_000_000_000,
      maxDepth: 40,
      maxPathBytes: 1024,
      maxMillis: 120_000,
      maxScanMillis: 2_000,
    });
  });

  it("DEFAULT_PHASE_BUDGETS (the per-phase time budgets) and the defaults derived from it", () => {
    expect(DEFAULT_PHASE_BUDGETS).toEqual({
      downloadMillis: 120_000,
      extractMillis: 120_000,
      fileScanMillis: 2_000,
      indexBuildMillis: 300_000,
    });
    expect(NOT_EXPORTED.DEFAULT_DOWNLOAD_MILLIS).toBe(DEFAULT_PHASE_BUDGETS.downloadMillis);
    expect(DEFAULT_EXTRACT_LIMITS.maxMillis).toBe(DEFAULT_PHASE_BUDGETS.extractMillis);
    expect(TAR_DEFAULT_LIMITS.maxMillis).toBe(DEFAULT_PHASE_BUDGETS.extractMillis);
    expect(DEFAULT_EXTRACT_LIMITS.maxScanMillis).toBe(DEFAULT_PHASE_BUDGETS.fileScanMillis);
    expect(TAR_DEFAULT_LIMITS.maxScanMillis).toBe(DEFAULT_PHASE_BUDGETS.fileScanMillis);
  });
});

describe("numeric caps: defaults that are not exported, pinned by behaviour", () => {
  it("the loader refuses a declared compressed size over 64,000,000 bytes and admits exactly 64,000,000", async () => {
    const gz = repoTarball(ROOT, { "a.py": "x = 1\n" });
    const over = await loadSnapshot(id, { fetch: { fetchFn: declaring(NOT_EXPORTED.DEFAULT_MAX_COMPRESSED + 1, gz) } });
    expect(over).toEqual({ ok: false, reason: "too-large" });
    const at = await loadSnapshot(id, { fetch: { fetchFn: declaring(NOT_EXPORTED.DEFAULT_MAX_COMPRESSED, gz) } });
    expect(at.ok).toBe(true);
  });

  it("the fetcher refuses a declared size over 200,000,000 bytes when the caller passes no cap, and admits exactly that", async () => {
    const body = new Uint8Array(8);
    const over = await fetchSnapshotTar("o", "r", SHA, {
      fetchFn: declaring(NOT_EXPORTED.DEFAULT_FETCH_MAX_COMPRESSED + 1, body),
    });
    expect(over).toEqual({ kind: "too-large", contentLength: NOT_EXPORTED.DEFAULT_FETCH_MAX_COMPRESSED + 1 });
    const at = await fetchSnapshotTar("o", "r", SHA, {
      fetchFn: declaring(NOT_EXPORTED.DEFAULT_FETCH_MAX_COMPRESSED, body),
    });
    expect(at.kind).toBe("ok");
    if (at.kind === "ok") await at.tar.cancel();
  });

  it("the download phase is time-capped at 120,000 ms by default and by maxMillis when given", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    expect(await loadSnapshot(id, { fetch: { fetchFn: notFound } })).toEqual({ ok: false, reason: "not-found" });
    expect(timeout).toHaveBeenLastCalledWith(NOT_EXPORTED.DEFAULT_DOWNLOAD_MILLIS);
    await loadSnapshot(id, { fetch: { fetchFn: notFound }, limits: { maxMillis: 5000 } });
    expect(timeout).toHaveBeenLastCalledWith(5000);
  });
});

describe("numeric caps: the two compressed-size defaults are deliberately different (CIB-26 follow-up 2)", () => {
  // The loader always passes its own cap, so the fetcher default (200,000,000) is reached only by a caller of `fetchSnapshotTar`
  // that passes none (tests today). It is a looser backstop for the lower-level primitive, not a second production limit.
  it("the loader's production cap is never looser than the fetcher's own default", () => {
    expect(NOT_EXPORTED.DEFAULT_MAX_COMPRESSED).toBeLessThanOrEqual(NOT_EXPORTED.DEFAULT_FETCH_MAX_COMPRESSED);
  });

  it("through the loader a declared size between the two defaults is refused: the fetcher default does not apply", async () => {
    const between = NOT_EXPORTED.DEFAULT_MAX_COMPRESSED + 1;
    expect(between).toBeLessThan(NOT_EXPORTED.DEFAULT_FETCH_MAX_COMPRESSED);
    const out = await loadSnapshot(id, { fetch: { fetchFn: declaring(between, new Uint8Array(8)) } });
    expect(out).toEqual({ ok: false, reason: "too-large" });
  });
});

describe("numeric caps: the recorded values in docs/engineering/SNAPSHOT-CAPS.md equal the code", () => {
  it("every capped constant has a row with the same value, and the doc has no row the code lacks", () => {
    expect(docValues()).toEqual(codeValues());
  });
});
