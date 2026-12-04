import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { evaluateExpression } from "./licences.mjs";

// Built-output licence/notice check (CIB-38). Offline and deterministic, Node stdlib only: it reads the files of ONE built
// extension directory (e.g. apps/extension/.output/chrome-mv3) as text and never executes, imports or evaluates them.
//   (1) scope: a package the allowlist marks `scope: "build-time-only"` (lightningcss and its platform packages) must not appear by
//       name in any emitted text file; its MPL-2.0 obligations are only avoided while it stays out of the shipped artifact.
//   (2) notices: the production closure is `typescript` only, so an emitted JS/CSS file may carry an `@license` or
//       `SPDX-License-Identifier` marker only if it names an allowlisted licence and no licence the allowlist only admits through a
//       scoped package exception (MPL-2.0). Any other marker is unexpected and FAILS.
// It fails closed: unreadable, symlinked, over-cap or empty output is a problem, never a pass. It is a text heuristic over emitted
// bytes: a minifier that strips comments or obfuscates names defeats it, and it has not been run against a real build (NOT_VERIFIED).

export const LIMITS = Object.freeze({
  maxEntries: 500,
  maxDepth: 8,
  maxFileBytes: 8 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
});
const NEEDLE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".css", ".html", ".json", ".map"]);
const MARKER_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".css"]);
const WINDOW = 300;
const show = (s) => JSON.stringify(s.length > 80 ? `${s.slice(0, 80)}...` : s);

/** Package names with scope build-time-only, longest first (so a platform package is reported by its own name). */
export function buildTimeNeedles(allow) {
  const names = (allow?.packages ?? []).filter(
    (p) => p?.scope === "build-time-only" && typeof p.name === "string" && p.name !== "",
  );
  return [...new Set(names.map((p) => p.name))].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
}

/** Licence ids admitted only through a scoped package exception: a marker naming one of them is never acceptable. */
function blockedLicences(allow) {
  return new Set((allow?.packages ?? []).map((p) => p?.licence).filter((l) => typeof l === "string" && l !== ""));
}

/** Text after each occurrence of `needle` (lower-case search), up to the end marker or WINDOW chars. */
function windows(text, lower, needle, stop) {
  const out = [];
  for (let i = lower.indexOf(needle); i !== -1; i = lower.indexOf(needle, i + needle.length)) {
    let w = text.slice(i + needle.length, i + needle.length + WINDOW);
    const cut = stop.map((s) => w.indexOf(s)).filter((n) => n !== -1);
    if (cut.length > 0) w = w.slice(0, Math.min(...cut));
    out.push(w);
  }
  return out;
}

/** True unless `expr` parses and EVERY identifier in it is allowlisted and none is admitted only through a package exception. */
function badExpression(expr, allowed, blocked) {
  if (!evaluateExpression(expr, allowed).ok) return true;
  const ids = expr.split(/[\s()]+/).filter((t) => t !== "" && t !== "AND" && t !== "OR");
  return ids.some((t) => !allowed.has(t) || blocked.has(t));
}

/**
 * The licence expression after each `@license`: in a `//` comment the rest of that line, in a block comment the first non-empty
 * line (decoration `*` and `:` stripped) before `*\/`. Nothing after it is read, so text that follows the comment cannot count.
 */
function licenceExpressions(text, lower) {
  const out = [];
  for (let i = lower.indexOf("@license"); i !== -1; i = lower.indexOf("@license", i + 8)) {
    const lineStart = text.lastIndexOf("\n", i) + 1;
    const lineComment = text.slice(lineStart, i).includes("//");
    let w = text.slice(i + 8, i + 8 + WINDOW);
    const cut = (lineComment ? ["\n", "\r"] : ["*/"]).map((c) => w.indexOf(c)).filter((n) => n !== -1);
    if (cut.length > 0) w = w.slice(0, Math.min(...cut));
    const line = w
      .split(/\r?\n|\r/)
      .map((l) => l.replace(/^[\s*:]+/, "").trim())
      .find((l) => l !== "");
    out.push(line ?? "");
  }
  return out;
}

/** Problems for one file's text: build-time package names (all text files) and unexpected licence markers (JS/CSS). */
export function checkText(rel, text, ext, allow) {
  const problems = [];
  const lower = text.toLowerCase();
  for (const n of buildTimeNeedles(allow)) {
    if (lower.includes(n.toLowerCase()))
      problems.push(`${rel}: build-time-only package "${n}" appears in the built output`);
  }
  if (!MARKER_EXTENSIONS.has(ext)) return problems;
  const allowed = new Set((allow?.licences ?? []).map((l) => l?.id).filter((i) => typeof i === "string"));
  const blocked = blockedLicences(allow);
  for (const w of windows(text, lower, "spdx-license-identifier", ["\n", "\r", "*/"])) {
    const expr = w.replace(/^\s*:/, "").trim();
    if (badExpression(expr, allowed, blocked)) problems.push(`${rel}: unexpected SPDX marker ${show(expr)}`);
  }
  for (const expr of licenceExpressions(text, lower)) {
    if (badExpression(expr, allowed, blocked)) problems.push(`${rel}: unexpected @license marker ${show(expr)}`);
  }
  return problems;
}

/**
 * Scans the directory `dir` against `allow` (parsed licence-allowlist.json). Returns `{ problems, scanned }`.
 * Fails closed: missing/non-directory root, symlink or special entry, depth/entry/size caps, or no JS/CSS file found.
 */
export function scanBuiltOutput(dir, allow, limits = LIMITS) {
  const problems = [];
  let scanned = 0;
  let entries = 0;
  let total = 0;
  let sawCode = false;
  let rootStat;
  try {
    rootStat = lstatSync(dir);
  } catch {
    return { problems: [`built output directory not readable: ${dir}`], scanned };
  }
  if (!rootStat.isDirectory()) return { problems: [`built output path is not a directory: ${dir}`], scanned };
  const walk = (abs, rel, depth) => {
    if (depth > limits.maxDepth) {
      problems.push(`${rel || "."}: nested deeper than ${limits.maxDepth} levels`);
      return;
    }
    let names;
    try {
      names = readdirSync(abs).sort();
    } catch {
      problems.push(`${rel || "."}: directory not readable`);
      return;
    }
    for (const name of names) {
      if (++entries > limits.maxEntries) {
        if (entries === limits.maxEntries + 1)
          problems.push(`more than ${limits.maxEntries} entries in the built output`);
        return;
      }
      const a = path.join(abs, name);
      const r = rel === "" ? name : `${rel}/${name}`;
      let st;
      try {
        st = lstatSync(a);
      } catch {
        problems.push(`${r}: not readable`);
        continue;
      }
      if (st.isSymbolicLink()) problems.push(`${r}: symlink in the built output is not followed`);
      else if (st.isDirectory()) walk(a, r, depth + 1);
      else if (!st.isFile()) problems.push(`${r}: not a regular file`);
      else {
        const ext = path.extname(name).toLowerCase();
        if (!NEEDLE_EXTENSIONS.has(ext)) continue;
        if (MARKER_EXTENSIONS.has(ext)) sawCode = true;
        if (st.size > limits.maxFileBytes) {
          problems.push(`${r}: ${st.size} bytes exceeds the ${limits.maxFileBytes} byte per-file cap`);
          continue;
        }
        total += st.size;
        if (total > limits.maxTotalBytes) {
          if (total - st.size <= limits.maxTotalBytes)
            problems.push(`scanned files exceed the ${limits.maxTotalBytes} byte total cap`);
          continue;
        }
        let text;
        try {
          const fd = openSync(a, "r");
          try {
            const buf = Buffer.alloc(st.size);
            const n = readSync(fd, buf, 0, st.size, 0);
            text = buf.subarray(0, n).toString("utf8");
          } finally {
            closeSync(fd);
          }
        } catch {
          problems.push(`${r}: not readable`);
          continue;
        }
        scanned++;
        problems.push(...checkText(r, text, ext, allow));
      }
    }
  };
  walk(dir, "", 0);
  if (!sawCode) problems.push("no JS or CSS file found in the built output (empty or wrong directory)");
  return { problems, scanned };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (dir === undefined) {
    console.error("usage: node tools/quality-gates/builtOutput.mjs <built-output-dir>");
    process.exit(2);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const allow = JSON.parse(readFileSync(path.join(here, "licence-allowlist.json"), "utf8"));
  const { problems, scanned } = scanBuiltOutput(path.resolve(dir), allow);
  for (const p of problems) console.error(`built-output: ${p}`);
  console.log(`built-output: scanned ${scanned} files, ${problems.length} problems`);
  if (problems.length > 0) process.exit(1);
}
