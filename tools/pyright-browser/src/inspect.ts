// Static CSP and network-capability inspector for emitted JavaScript and HTML. A HEURISTIC textual scan, not a
// security proof: it over-approximates simple forms (it also matches inside strings and comments) but it can miss
// dynamically composed names and indirect access (see KNOWN_MISSES). It never executes the scanned code.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { renderTypeshedModule, TYPESHED_GLOBAL, TYPESHED_MODULE } from "./typeshed.ts";

export const KNOWN_MISSES: readonly string[] = [
  "names built at runtime (self['fe'+'tch'], String.fromCharCode, atob) and Reflect.get/Object.getOwnPropertyDescriptor access",
  "destructuring or indirect aliasing of a global (const {fetch}=self; const g=self; g.fetch(u)) beyond the simple `=name` forms",
  "capabilities reached through other objects (importScripts via a Worker wrapper, WebAssembly.instantiateStreaming, sendBeacon via aliases)",
  "the WebAssembly import section (wasm files are not inspected at all)",
  "non-literal code loaded from data: or blob: URLs, and obfuscated code beyond the \\u00XX escape heuristic",
];

export type Classification = "blocking" | "needs-replacement" | "needs-review" | "benign";
export type Category = "csp-eval" | "csp-remote-code" | "csp-inline" | "network" | "obfuscation";

export interface Finding {
  file: string;
  offset: number;
  line: number;
  rule: string;
  category: Category;
  classification: Classification;
  justification: string;
  match: string;
  context: string;
}

export interface Report {
  scannedFiles: string[];
  /** Generated typeshed stdlib modules verified structurally as data; not regex-scanned (see isStdlibDataModule). */
  dataFiles: string[];
  unscannedFiles: string[];
  findings: Finding[];
  counts: Record<Classification, number>;
}

interface Rule {
  id: string;
  category: Category;
  re: RegExp;
  htmlOnly?: boolean;
  classify(match: RegExpExecArray, text: string): { classification: Classification; justification: string };
}

const REMOTE_URL = /^\s*["'`]\s*(?:https?:)?\/\//;
// A global name not reached through another object, or reached through window./self./globalThis.
const GP = String.raw`(?:(?<![\w$.])|(?<=\b(?:window|self|globalThis)\s{0,3}\.\s{0,3}))`;
const GLOBAL_PREFIX = String.raw`(?:(?:window|self|globalThis)\s*\.\s*)?`;
const SENSITIVE = "eval|Function|fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts";
const afterMatch = (m: RegExpExecArray, text: string, n = 80): string =>
  text.slice(m.index + m[0].length, m.index + m[0].length + n);
const typeofBefore = (m: RegExpExecArray, text: string): boolean =>
  new RegExp(String.raw`typeof\s*${GLOBAL_PREFIX}$`).test(text.slice(Math.max(0, m.index - 30), m.index));

function netRule(id: string, re: RegExp): Rule {
  return {
    id,
    category: "network",
    re,
    classify(m, text) {
      if (typeofBefore(m, text)) {
        return {
          classification: "benign",
          justification: `${id}: feature-detection only (typeof), no call or construction`,
        };
      }
      return {
        classification: "needs-replacement",
        justification: `${id} gives the worker a network or sync-IO capability; the analyzer zone must use our own adapter`,
      };
    },
  };
}

const blocking = (justification: string) => () => ({ classification: "blocking" as const, justification });

export const RULES: readonly Rule[] = [
  {
    id: "eval",
    category: "csp-eval",
    re: new RegExp(`${GP}eval\\s*\\(`, "g"),
    classify: blocking("eval throws EvalError under script-src 'self' 'wasm-unsafe-eval'"),
  },
  {
    id: "indirect-eval",
    category: "csp-eval",
    re: new RegExp(String.raw`\(\s*0\s*,\s*${GLOBAL_PREFIX}eval\s*\)`, "g"),
    classify: blocking("indirect eval ((0,eval)(...)) throws EvalError under our CSP"),
  },
  {
    id: "Function",
    category: "csp-eval",
    re: new RegExp(`${GP}Function\\s*\\(`, "g"),
    classify(m, text) {
      if (
        /^(?:new\s+)?(?:\w+\s*\.\s*)?Function\s*\(\s*["']return this;?["']\s*\)/.test(text.slice(m.index, m.index + 80))
      ) {
        return {
          classification: "benign",
          justification:
            "constant global-object probe (return this); throws EvalError under our CSP, so only benign when the caller falls back (confirm in the runtime negative test)",
        };
      }
      const variable = !/^\s*["'`]/.test(afterMatch(m, text, 20));
      return {
        classification: "blocking",
        justification: `Function constructor compiles strings${variable ? " (non-literal argument)" : ""}; EvalError under our CSP`,
      };
    },
  },
  {
    id: "timer-string",
    category: "csp-eval",
    re: /(?<![\w$.])set(?:Timeout|Interval)\s*\(\s*["'`]/g,
    classify: blocking("timer with a string argument is an eval; EvalError under our CSP"),
  },
  {
    id: "timer-variable",
    category: "csp-eval",
    re: /(?<![\w$.])set(?:Timeout|Interval)\s*\(\s*[A-Za-z_$][\w$]*\s*[,)]/g,
    classify: () => ({
      classification: "needs-replacement",
      justification: "timer whose first argument is a variable: cannot show it is a function and not a string (eval)",
    }),
  },
  {
    id: "importScripts",
    category: "csp-remote-code",
    re: new RegExp(`${GP}importScripts\\s*\\(`, "g"),
    classify(m, text) {
      if (REMOTE_URL.test(afterMatch(m, text))) {
        return {
          classification: "blocking",
          justification: "importScripts of a remote URL violates script-src 'self'",
        };
      }
      return {
        classification: "needs-replacement",
        justification:
          "importScripts loads code at runtime; target not statically a bundled file, must be removed or pinned",
      };
    },
  },
  {
    id: "dynamic-import",
    category: "csp-remote-code",
    re: /(?<![\w$.])import\s*\(/g,
    classify(m, text) {
      const arg = afterMatch(m, text);
      if (REMOTE_URL.test(arg)) {
        return {
          classification: "blocking",
          justification: "dynamic import of a remote URL violates script-src 'self'",
        };
      }
      if (/^\s*["'`](?:\.{1,2}\/|\/)/.test(arg)) {
        return {
          classification: "benign",
          justification: "dynamic import of a same-origin relative chunk (script-src 'self')",
        };
      }
      return {
        classification: "needs-replacement",
        justification: "dynamic import with a non-literal specifier; target cannot be shown to be same-origin",
      };
    },
  },
  {
    id: "document.write",
    category: "csp-inline",
    re: /document\s*(?:\.\s*write(?:ln)?\s*\(|\[\s*["']write(?:ln)?["']\s*\])/g,
    classify: blocking("document.write can inject inline script; not usable in extension pages"),
  },
  {
    id: "inline-handler-attr",
    category: "csp-inline",
    re: /setAttribute\s*\(\s*["']on[a-z]+["']|<[a-zA-Z][^<>"']{0,200}\son[a-z]{3,}\s*=\s*["']/g,
    classify: blocking("inline event handler attributes are blocked by CSP (no 'unsafe-inline')"),
  },
  {
    id: "handler-property",
    category: "csp-inline",
    re: /\.on[a-z]{3,}\s*=(?!=)\s*["'`]?/g,
    classify(m) {
      return /["'`]$/.test(m[0])
        ? {
            classification: "blocking",
            justification: "string assigned to an on* handler property is evaluated as code; blocked by CSP",
          }
        : {
            classification: "benign",
            justification: "on* property assigned a non-string value (a function) is CSP-safe",
          };
    },
  },
  {
    id: "inline-script",
    category: "csp-inline",
    htmlOnly: true,
    re: /<script\b(?![^>]*\bsrc\s*=)[^>]*>\s*[^\s<]/gi,
    classify: blocking("inline <script> body is blocked by CSP (no 'unsafe-inline')"),
  },
  netRule("fetch", /(?<![\w$])fetch\s*\(/g),
  netRule("XMLHttpRequest", new RegExp(`${GP}XMLHttpRequest\\b`, "g")),
  {
    id: "sync-xhr-open",
    category: "network",
    re: /\.open\(\s*[^,;{}]{1,60},[^;{}]{1,300}?,\s*(?:!1|false)\s*[,)]/g,
    classify: () => ({
      classification: "needs-replacement",
      justification:
        "synchronous XMLHttpRequest open (async=false); upstream BrowserFileSystem and cancellation use this and must be replaced",
    }),
  },
  netRule("WebSocket", new RegExp(`${GP}WebSocket\\b`, "g")),
  netRule("EventSource", new RegExp(`${GP}EventSource\\b`, "g")),
  netRule("sendBeacon", /\bsendBeacon\b/g),
  {
    id: "alias",
    category: "network",
    re: new RegExp(
      String.raw`(?<!\(\s*0\s*)(?:[=,:(?|&]|\breturn\s)\s*${GLOBAL_PREFIX}(?:eval|Function|fetch|XMLHttpRequest|WebSocket|EventSource)\s*(?=[,;)}\]])`,
      "g",
    ),
    classify: () => ({
      classification: "needs-replacement",
      justification:
        "a sensitive global is aliased or passed as a value, so later calls through the alias are not visible to this scan",
    }),
  },
  {
    id: "computed-access",
    category: "network",
    re: new RegExp(String.raw`\[\s*["'\`](?:${SENSITIVE})["'\`]\s*\]`, "g"),
    classify: () => ({
      classification: "needs-review",
      justification: "bracket access to a sensitive global name; needs a human or runtime check of what is called",
    }),
  },
  {
    id: "unicode-escape",
    category: "obfuscation",
    re: /\\u00[0-9a-fA-F]{2}|\\u\{[0-9a-fA-F]+\}/g,
    classify: () => ({
      classification: "needs-review",
      justification:
        "unicode escape can spell an identifier or string that evades name matching; also common in benign strings (check context)",
    }),
  },
];

const JS_EXT = new Set([".js", ".mjs", ".cjs"]);
const HTML_EXT = new Set([".html", ".htm"]);

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

function lineOf(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export function scanSource(file: string, text: string, contextChars = 60): Finding[] {
  const findings: Finding[] = [];
  const starts = lineStarts(text);
  const isHtml = HTML_EXT.has(path.extname(file));
  for (const rule of RULES) {
    if (rule.htmlOnly && !isHtml) continue;
    const re = new RegExp(rule.re.source, rule.re.flags.includes("g") ? rule.re.flags : `${rule.re.flags}g`);
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const { classification, justification } = rule.classify(m, text);
      const lo = Math.max(0, m.index - contextChars);
      const hi = Math.min(text.length, m.index + m[0].length + contextChars);
      findings.push({
        file,
        offset: m.index,
        line: lineOf(starts, m.index),
        rule: rule.id,
        category: rule.category,
        classification,
        justification,
        match: m[0],
        context: text.slice(lo, hi).replace(/\s+/g, " "),
      });
    }
  }
  return findings.sort((a, b) => a.file.localeCompare(b.file) || a.offset - b.offset || a.rule.localeCompare(b.rule));
}

function walk(dir: string, root = dir): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, root));
    else if (e.isFile()) out.push(path.relative(root, full).split(path.sep).join("/"));
  }
  return out.sort();
}

const STDLIB_PREFIX = `self.${TYPESHED_GLOBAL} = `;

/**
 * True only for the exact bytes `renderTypeshedModule` generates: the fixed prefix, one JSON object of string values,
 * `;\n`, and nothing else. The literal is parsed with JSON.parse (never executed) and the module is re-rendered from the
 * parse and compared, so extra statements, comments, calls, duplicate keys, reordering, whitespace or an unescaped `<` all
 * fail. Anything that is not a match must go through the normal scan (fail closed).
 */
export function isStdlibDataModule(input: string | Buffer): boolean {
  const text = typeof input === "string" ? input : input.toString("utf8");
  // Invalid UTF-8 decodes to U+FFFD; the bytes must survive a decode and re-encode unchanged.
  if (typeof input !== "string" && !Buffer.from(text, "utf8").equals(input)) return false;
  if (!text.startsWith(STDLIB_PREFIX) || !text.endsWith(";\n")) return false;
  const literal = text.slice(STDLIB_PREFIX.length, -2);
  if (!literal.startsWith("{") || literal.includes("<")) return false;
  let value: unknown;
  try {
    value = JSON.parse(literal);
  } catch {
    return false;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  if (!entries.every((e): e is [string, string] => typeof e[1] === "string")) return false;
  return renderTypeshedModule(new Map(entries)) === text;
}

/** A manifest entry to bind a data file to: `path` relative to the scanned directory, `sha256` of its bytes. */
export interface ManifestEntry {
  path: string;
  sha256: string;
}

export interface ScanDirOptions {
  /** When given, a stdlib module is data only if its sha256 equals the entry with its path; without it, the exact generated shape alone decides. */
  manifest?: readonly ManifestEntry[];
}

export function scanDir(dir: string, opts: ScanDirOptions = {}): Report {
  const files = walk(dir);
  const isScanned = (f: string): boolean => JS_EXT.has(path.extname(f)) || HTML_EXT.has(path.extname(f));
  const candidates = files.filter(isScanned);
  const scannedFiles: string[] = [];
  const dataFiles: string[] = [];
  const findings: Finding[] = [];
  for (const f of candidates) {
    const buf = fs.readFileSync(path.join(dir, f));
    const text = buf.toString("utf8");
    const bound =
      !opts.manifest ||
      opts.manifest.some((m) => m.path === f && m.sha256 === crypto.createHash("sha256").update(buf).digest("hex"));
    if (path.posix.basename(f) === TYPESHED_MODULE && bound && isStdlibDataModule(buf)) {
      dataFiles.push(f);
      continue;
    }
    scannedFiles.push(f);
    findings.push(...scanSource(f, text));
  }
  const unscannedFiles = files.filter((f) => !isScanned(f));
  const counts: Record<Classification, number> = { blocking: 0, "needs-replacement": 0, "needs-review": 0, benign: 0 };
  for (const f of findings) counts[f.classification]++;
  return { scannedFiles, dataFiles, unscannedFiles, findings, counts };
}

/** Unscanned files whose extension is not explicitly allowed (e.g. [".map"]); these must fail the inspection. */
export function disallowedUnscanned(report: Report, allowExts: readonly string[]): string[] {
  const allow = new Set(allowExts.map((e) => e.toLowerCase()));
  return report.unscannedFiles.filter((f) => !allow.has(path.extname(f).toLowerCase()));
}
