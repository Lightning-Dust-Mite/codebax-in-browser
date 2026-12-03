// Read-only snapshot view for the Python indexer (CIB-29). The whole world an engine can see is `Map<string, Uint8Array>`; every
// served read is logged so a test can prove nothing else was touched. Mirrors the TS indexer's path rules (CBXS path validity).

import { MAX_PATH_BYTES } from "../../defShard";
import type { PyFileSkip, PyLimits, PySnapshotVfs } from "./port";

export const PY_SOURCE = /\.pyi?$/;
const encoder = new TextEncoder();
const strictDecoder = new TextDecoder("utf-8", { fatal: true });

/** Normalised snapshot key, or null when it cannot be a CBXS path. */
export function normalizePath(raw: string): string | null {
  const kept: string[] = [];
  for (const seg of raw.replaceAll("\\", "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return null;
    kept.push(seg);
  }
  const path = kept.join("/");
  if (path === "" || path.includes("\n") || path.includes("\0") || path.includes("﻿")) return null;
  if (path !== path.toWellFormed() || path !== path.normalize("NFC")) return null;
  return encoder.encode(path).length <= MAX_PATH_BYTES ? path : null;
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
    if (bytes.has(key)) {
      bump("invalid-path"); // two raw names normalising to one key: ambiguous, refuse the later one
      continue;
    }
    if (bytes.size >= limits.maxFiles) {
      bump("file-limit");
      filesDropped++;
      continue;
    }
    const data = files.get(name) as Uint8Array;
    if (data.length > limits.maxFileBytes) {
      bump("too-large");
      continue;
    }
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
