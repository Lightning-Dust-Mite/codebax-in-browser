// Static CSP and network-capability inspector for emitted JavaScript. A textual scan: it over-approximates (matches
// inside strings and comments too), so it can produce false positives but should not miss a call site. It never
// executes the scanned code.
import fs from "node:fs";
import path from "node:path";

export type Classification = "blocking" | "needs-replacement" | "benign";
export type Category = "csp-eval" | "csp-remote-code" | "csp-inline" | "network";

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
  unscannedFiles: string[];
  findings: Finding[];
  counts: Record<Classification, number>;
}

interface Rule {
  id: string;
  category: Category;
  re: RegExp;
  classify(match: RegExpExecArray, text: string): { classification: Classification; justification: string };
}

const REMOTE_URL = /^\s*["'`]\s*(?:https?:)?\/\//;
const afterMatch = (m: RegExpExecArray, text: string, n = 80): string =>
  text.slice(m.index + m[0].length, m.index + m[0].length + n);
const nameBefore = (m: RegExpExecArray, text: string): string => text.slice(Math.max(0, m.index - 12), m.index);

const nonCall = (rule: string): { classification: Classification; justification: string } => ({
  classification: "benign",
  justification: `${rule}: feature-detection only (typeof/in/comparison), no call or construction`,
});

function netRule(id: string, re: RegExp): Rule {
  return {
    id,
    category: "network",
    re,
    classify(m, text) {
      if (/typeof\s*$/.test(nameBefore(m, text))) return nonCall(id);
      return {
        classification: "needs-replacement",
        justification: `${id} gives the worker a network or sync-IO capability; the analyzer zone must use our own adapter`,
      };
    },
  };
}

export const RULES: readonly Rule[] = [
  {
    id: "eval",
    category: "csp-eval",
    re: /(?<![\w$.])eval\s*\(/g,
    classify: () => ({
      classification: "blocking",
      justification: "eval throws EvalError under script-src 'self' 'wasm-unsafe-eval'",
    }),
  },
  {
    id: "new-Function",
    category: "csp-eval",
    re: /new\s+Function\s*\(|(?<![\w$.])Function\s*\(\s*["'`]/g,
    classify(m, text) {
      if (/^(?:new\s+)?Function\s*\(\s*["']return this;?["']\s*\)/.test(text.slice(m.index, m.index + 80))) {
        return {
          classification: "benign",
          justification:
            "constant global-object probe (return this); throws EvalError under our CSP, so only benign when the caller falls back (confirm in the runtime negative test)",
        };
      }
      return {
        classification: "blocking",
        justification: "Function constructor compiles strings; EvalError under our CSP",
      };
    },
  },
  {
    id: "timer-string",
    category: "csp-eval",
    re: /(?<![\w$])set(?:Timeout|Interval)\s*\(\s*["'`]/g,
    classify: () => ({
      classification: "blocking",
      justification: "timer with a string argument is an eval; EvalError under our CSP",
    }),
  },
  {
    id: "importScripts",
    category: "csp-remote-code",
    re: /(?<![\w$])importScripts\s*\(/g,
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
    re: /document\s*\.\s*write(?:ln)?\s*\(/g,
    classify: () => ({
      classification: "blocking",
      justification: "document.write can inject inline script; not usable in extension pages",
    }),
  },
  {
    id: "inline-handler-attr",
    category: "csp-inline",
    re: /setAttribute\s*\(\s*["']on[a-z]+["']|<[a-zA-Z][^<>"']{0,200}\son[a-z]{3,}\s*=\s*["']/g,
    classify: () => ({
      classification: "blocking",
      justification: "inline event handler attributes are blocked by CSP (no 'unsafe-inline')",
    }),
  },
  netRule("fetch", /(?<![\w$])fetch\s*\(|\b(?:self|globalThis|window)\s*\.\s*fetch\b/g),
  netRule("XMLHttpRequest", /(?<![\w$.])XMLHttpRequest\b/g),
  {
    id: "sync-xhr-open",
    category: "network",
    re: /\.open\(\s*[^,()]{1,60},\s*[^,()]{1,200},\s*(?:!1|false)\s*[,)]/g,
    classify: () => ({
      classification: "needs-replacement",
      justification:
        "synchronous XMLHttpRequest open (async=false); upstream BrowserFileSystem and cancellation use this and must be replaced",
    }),
  },
  netRule("WebSocket", /(?<![\w$.])WebSocket\b/g),
  netRule("EventSource", /(?<![\w$.])EventSource\b/g),
  netRule("sendBeacon", /\bsendBeacon\b/g),
];

const JS_EXT = new Set([".js", ".mjs", ".cjs"]);

export function scanSource(file: string, text: string, contextChars = 60): Finding[] {
  const findings: Finding[] = [];
  for (const rule of RULES) {
    const re = new RegExp(rule.re.source, rule.re.flags.includes("g") ? rule.re.flags : `${rule.re.flags}g`);
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const { classification, justification } = rule.classify(m, text);
      const lo = Math.max(0, m.index - contextChars);
      const hi = Math.min(text.length, m.index + m[0].length + contextChars);
      let line = 1;
      for (let i = text.indexOf("\n"); i !== -1 && i < m.index; i = text.indexOf("\n", i + 1)) line++;
      findings.push({
        file,
        offset: m.index,
        line,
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

export function scanDir(dir: string): Report {
  const files = walk(dir);
  const scannedFiles = files.filter((f) => JS_EXT.has(path.extname(f)));
  const unscannedFiles = files.filter((f) => !JS_EXT.has(path.extname(f)));
  const findings = scannedFiles.flatMap((f) => scanSource(f, fs.readFileSync(path.join(dir, f), "utf8")));
  const counts: Record<Classification, number> = { blocking: 0, "needs-replacement": 0, benign: 0 };
  for (const f of findings) counts[f.classification]++;
  return { scannedFiles, unscannedFiles, findings, counts };
}
