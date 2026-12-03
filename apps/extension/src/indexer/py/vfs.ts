// Read-only snapshot view for the Python indexer (CIB-29). The whole world an engine can see is `Map<string, Uint8Array>`; every
// served read is logged so a test can prove nothing else was touched. Mirrors the TS indexer's path rules (CBXS path validity).

import { MAX_PATH_BYTES } from "../../defShard";
import type { PyFileSkip, PyLimits, PySnapshotVfs } from "./port";

export const PY_SOURCE = /\.pyi?$/;
const encoder = new TextEncoder();
const strictDecoder = new TextDecoder("utf-8", { fatal: true });

/** First path segment reserved for engine-provided files (stubs, builtins); a repository must not shadow it. */
export const RESERVED_PREFIX = "__codebax_";

/**
 * The snapshot key itself when `raw` is already canonical, else null. Nothing is silently rewritten: absolute paths, backslashes,
 * drive letters, empty / `.` / `..` segments, NUL, newline, BOM, lone surrogates, non-NFC and over-long paths are refused.
 */
export function normalizePath(raw: string): string | null {
  if (raw === "" || raw.startsWith("/") || raw.includes("\\") || /^[A-Za-z]:/.test(raw)) return null;
  if (raw.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return null;
  if (raw.includes("\n") || raw.includes("\0") || raw.includes("\uFEFF")) return null;
  if (raw !== raw.toWellFormed() || raw !== raw.normalize("NFC")) return null;
  return encoder.encode(raw).length <= MAX_PATH_BYTES ? raw : null;
}

/**
 * A CR not followed by LF (including a final CR). Byte-level: CR and LF are single ASCII bytes in UTF-8. This runs on the bytes, before any
 * UTF-8 decoding, so a file that is both invalid UTF-8 and has a lone CR is counted as `lone-cr`, not `not-utf8` (one reason per file).
 */
function hasLoneCr(data: Uint8Array): boolean {
  for (let i = data.indexOf(13); i !== -1; i = data.indexOf(13, i + 1)) if (data[i + 1] !== 10) return true;
  return false;
}

export type PyVfs = PySnapshotVfs & {
  skipped: Partial<Record<PyFileSkip, number>>;
  ignored: number;
  filesDropped: number;
  /** Keys served by `readText` (the proof of what was read). */
  readLog(): readonly string[];
};

export function createPyVfs(files: ReadonlyMap<string, Uint8Array>, limits: PyLimits): PyVfs {
  const skipped: Partial<Record<PyFileSkip, number>> = {};
  const bump = (r: PyFileSkip): void => {
    skipped[r] = (skipped[r] ?? 0) + 1;
  };
  let ignored = 0;
  const bytes = new Map<string, Uint8Array>();
  const raw = [...files.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let filesDropped = 0;
  let totalBytes = 0;
  for (const name of raw) {
    if (!PY_SOURCE.test(name)) {
      ignored++;
      continue;
    }
    const key = normalizePath(name);
    if (key === null) {
      bump("invalid-path");
      continue;
    }
    if (key.startsWith(RESERVED_PREFIX)) {
      bump("reserved-path");
      continue;
    }
    const data = files.get(name) as Uint8Array;
    if (data.length > limits.maxFileBytes) {
      bump("too-large");
      continue;
    }
    if (hasLoneCr(data)) {
      bump("lone-cr"); // not served: an engine's CR-aware line numbers would disagree with the LF-only model, also across files
      continue;
    }
    if (totalBytes + data.length > limits.maxTotalBytes) {
      bump("total-bytes-limit");
      continue;
    }
    if (bytes.size >= limits.maxFiles) {
      bump("file-limit");
      filesDropped++;
      continue;
    }
    totalBytes += data.length;
    bytes.set(key, data);
  }
  const paths = [...bytes.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const log: string[] = [];
  const text = new Map<string, string | undefined>();
  return {
    paths,
    skipped,
    ignored,
    filesDropped,
    has: (key) => bytes.has(key),
    readText(key) {
      const data = bytes.get(key);
      if (data === undefined) return undefined;
      if (!text.has(key)) {
        log.push(key);
        try {
          const s = strictDecoder.decode(data);
          text.set(key, s.startsWith("﻿") ? s.slice(1) : s);
        } catch {
          text.set(key, undefined);
        }
      }
      return text.get(key);
    },
    readLog: () => log,
  };
}
