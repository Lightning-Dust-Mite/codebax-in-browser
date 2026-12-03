import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const PYRIGHT_REPO = "https://github.com/microsoft/pyright";
export const PYRIGHT_TAG = "1.1.415";
export const PYRIGHT_COMMIT = "1205312ab1ac970ac49b5e0f0cb1967a3e720e5e";

export interface ManifestFile {
  path: string;
  rawBytes: number;
  gzBytes: number;
  sha256: string;
}

export interface Manifest {
  repo: string;
  tag: string;
  commit: string;
  builtAt: string;
  node: string;
  tools: Record<string, string>;
  files: ManifestFile[];
  /** CodeBax overlay sources copied into the checkout (empty for a plain upstream build). */
  overlay: ManifestFile[];
  totals: { rawBytes: number; gzBytes: number };
}

/** Refuse anything but the pinned commit; a tag can be moved, the sha cannot. */
export function assertPinnedCommit(actual: string): void {
  if (actual.trim().toLowerCase() !== PYRIGHT_COMMIT) {
    throw new Error(`refusing: checked-out commit ${actual.trim()} != pinned ${PYRIGHT_COMMIT} (tag ${PYRIGHT_TAG})`);
  }
}

export function describeFile(root: string, rel: string): ManifestFile {
  const buf = fs.readFileSync(path.join(root, rel));
  return {
    path: rel,
    rawBytes: buf.length,
    gzBytes: zlib.gzipSync(buf, { level: 9 }).length,
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
  };
}

export function buildManifest(
  root: string,
  rels: readonly string[],
  meta: { builtAt: string; node: string; tools: Record<string, string>; overlay?: readonly ManifestFile[] },
): Manifest {
  const { overlay = [], ...rest } = meta;
  const files = [...rels].sort().map((r) => describeFile(root, r));
  return {
    repo: PYRIGHT_REPO,
    tag: PYRIGHT_TAG,
    commit: PYRIGHT_COMMIT,
    ...rest,
    files,
    overlay: [...overlay],
    totals: {
      rawBytes: files.reduce((n, f) => n + f.rawBytes, 0),
      gzBytes: files.reduce((n, f) => n + f.gzBytes, 0),
    },
  };
}
