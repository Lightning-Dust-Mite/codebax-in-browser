// Identity of one analysis (CIB-28): the language chosen from the file path, the analyzer constants and the snapshot key the
// service worker pairs with every verdict (a verdict carries no identity of its own, see analyzerHost.ts). Pure, no TypeScript import:
// this module ships in the service worker, which must never reach the compiler (boundaries.ts).

import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import type { SnapshotIdentity } from "../snapshot/identity";
import type { Cooperative } from "../sw/cooperative";
import { PY_ENGINE_SHA256, PYRIGHT_VERSION } from "./pyEngineIdentity";

/** The languages an analyzer can be chosen for. `python` is routed only while the service worker's Python switch is on (swHandler). */
export type AnalyzerLanguage = "typescript" | "javascript" | "python";

/** Analyzer id and version recorded in the key. The version is the pinned `typescript` dependency (apps/extension/package.json). */
export const TS_ANALYZER = { id: "codebax-ts", version: "5.9.3" } as const;

/** Bumped when the indexer's options (inferred libs, shipped lib set) change, so shards built the old way are not reused. */
export const TS_OPTIONS_TAG = "codebax-ts-options-1";

/**
 * Analyzer id and version recorded in the key of a Python shard (ADR-0010 decision 8). The version carries the first 12 hex of the engine
 * sha256, so a rebuilt engine changes every key. This is the stored-shard identity, not `PY_OVERLAY_ENGINE` (see pyEngineIdentity.ts).
 */
export const PY_ANALYZER = {
  id: "pyright-codebax",
  version: `${PYRIGHT_VERSION}+${PY_ENGINE_SHA256.slice(0, 12)}`,
} as const;

/** Bumped when the Python indexer's options change. A Python snapshot has no config file in its fingerprint (see `configFingerprint`). */
export const PY_OPTIONS_TAG = "codebax-py-options-1";

const TS_FAMILY = /\.(?:tsx?|mts|cts)$/;
const JS_FAMILY = /\.(?:jsx?|mjs|cjs)$/;

const PY_FAMILY = /\.pyi?$/;

/**
 * The analyzer language for a file path, or null when none exists. Python is reported here but only routed when the service worker's
 * Python switch is on (swHandler `pythonEnabled`).
 */
export function languageOfPath(path: string): AnalyzerLanguage | null {
  if (TS_FAMILY.test(path)) return "typescript";
  if (JS_FAMILY.test(path)) return "javascript";
  if (PY_FAMILY.test(path)) return "python";
  return null;
}

// Same shape the snapshot allowlist keeps (snapshot/allowlist.ts): package.json, tsconfig*.json, jsconfig*.json in any directory.
const CONFIG = /(?:^|\/)(?:package|tsconfig[^/]*|jsconfig[^/]*)\.json$/;

const enc = new TextEncoder();

function frame(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += 4 + p.byteLength;
  const out = new Uint8Array(n);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const p of parts) {
    view.setUint32(at, p.byteLength);
    out.set(p, at + 4);
    at += 4 + p.byteLength;
  }
  return out;
}

/**
 * Hex SHA-256 over the analyzer options tag and every project config in the snapshot (sorted by path, length-framed so no value can
 * forge its neighbour). Deterministic for one snapshot and different when any config or the indexer options differ.
 * Python covers only `PY_OPTIONS_TAG`: the snapshot allowlist carries no pyproject and the engine reads no config, so no file content
 * may influence (or fragment) a Python key.
 */
export async function configFingerprint(
  files: ReadonlyMap<string, Uint8Array>,
  language: AnalyzerLanguage,
  subtle: Pick<SubtleCrypto, "digest"> = crypto.subtle,
): Promise<string> {
  const parts: Uint8Array[] = [enc.encode(language === "python" ? PY_OPTIONS_TAG : TS_OPTIONS_TAG)];
  if (language !== "python") {
    for (const path of [...files.keys()].filter((p) => CONFIG.test(p)).sort()) {
      parts.push(enc.encode(path), files.get(path) ?? new Uint8Array());
    }
  }
  return digestHex(parts, subtle);
}

async function digestHex(parts: Uint8Array[], subtle: Pick<SubtleCrypto, "digest">): Promise<string> {
  const digest = await subtle.digest("SHA-256", frame(parts) as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * `configFingerprint` with the O(files) path scan sliced by `co` (CIB-26): the same fingerprint for every input, but a cancel can
 * run between slices. Null when `co`'s stop predicate fired.
 */
export async function configFingerprintSliced(
  files: ReadonlyMap<string, Uint8Array>,
  language: AnalyzerLanguage,
  co: Cooperative,
  subtle: Pick<SubtleCrypto, "digest"> = crypto.subtle,
): Promise<string | null> {
  const parts: Uint8Array[] = [enc.encode(language === "python" ? PY_OPTIONS_TAG : TS_OPTIONS_TAG)];
  if (language !== "python") {
    const configs: string[] = [];
    const verdict = await co.eachSliced([...files.keys()], (p) => {
      if (CONFIG.test(p)) configs.push(p);
      return undefined;
    });
    if (verdict === "aborted") return null;
    for (const path of configs.sort()) parts.push(enc.encode(path), files.get(path) ?? new Uint8Array());
  }
  if (!(await co.checkpoint())) return null;
  return digestHex(parts, subtle);
}

/** The key under which this snapshot's shards are published and against which the client checks the request. */
export function snapshotKeyFor(
  identity: SnapshotIdentity,
  fingerprint: string,
  language: AnalyzerLanguage,
): SnapshotKey {
  const analyzer = language === "python" ? PY_ANALYZER : TS_ANALYZER;
  return {
    host: identity.host,
    repoId: identity.repoId,
    sha: identity.sha,
    configFingerprint: fingerprint,
    analyzer: { id: analyzer.id, version: analyzer.version },
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  };
}
