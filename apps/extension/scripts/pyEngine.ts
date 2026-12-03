// Verification of the CI-built Python engine (CIB-29, ADR-0010): `codebaxEngine.js` (Pyright overlay bundle) and
// `typeshed-stdlib.js` (data). Build-time only: this file is NOT shipped, so it may import `typescript`.
//
// What is checked, against the committed `py-engine.lock.json`:
//   1. sha256 and byte size of both files equal the lock.
//   2. The engine file is PARSED and every node is classified with the offscreen lint's own classifier (`classify`, not a fork).
//      The resulting multiset of (rule, detail) must EQUAL `lock.reviewedFindings` exactly: an extra, a missing or a count-changed
//      finding fails.
//   3. The HARD ZERO SET is enforced independently of the lock. `reviewedFindings` can NEVER relax it: the lock vocabulary
//      (`isLockable`) has no term for any zero-set item, so listing one is itself a lock error, and the scan reports any such
//      construct as a violation whatever the lock says. The zero set is: Worker, SharedWorker, eval, any `Function` construction
//      or reference except the single enumerated rspack global helper (identity-bound by exact shape and count 1) and three inert
//      data shapes (enum member name, object-literal key, `Function.prototype.toString.call`), WebAssembly, static or dynamic
//      import, and the network names fetch, XMLHttpRequest, WebSocket, WebTransport, EventSource, sendBeacon, RTCPeerConnection,
//      BroadcastChannel, importScripts, Image, serviceWorker.
//   4. `typeshed-stdlib.js` is DATA: it must parse to exactly one statement `self.codebaxTypeshedStdlib = {"<path>": "<text>", ...}`
//      with every value a string literal.
//
// LIMITS: a static check of one pinned artifact, not a sandbox or a proof. The scan folds only literal-built names (string and
// template literals, `+`, String.fromCharCode, array join). It cannot see `"Wor".concat("ker")`, split/reverse/join, atob,
// non-constant template substitutions, aliasing or any runtime-built name. The timer rule is shape-only (a non-literal first
// argument is accepted as a function; member-form timers such as `self.setTimeout(x,0)` are not observed; pure constant string
// timers are caught by `classify`). The unicode-escape rule inspects regex literals and string or no-substitution template
// literals only, not template head/middle/tail parts (the bundle has two harmless escaped-backslash cases there). The sha256 pin is
// the real control: any future lock update needs an actual byte review of the new artifact, not just a green scan.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { classify, type Finding, type LintProfile, OFFSCREEN_PROFILE } from "./offscreenAstLint.ts";

/**
 * The engine is scanned with the offscreen classifier's compiler shapes but WITHOUT the offscreen document's one `new Worker("/pyWorker.js")`
 * allowance (ADR-0010 decision 5: `Worker` is in the engine's hard zero set, whatever its shape). Stated explicitly so the zero set does
 * not depend on `classifyFinding` falling through for an exempted finding.
 */
export const ENGINE_PROFILE: LintProfile = { ...OFFSCREEN_PROFILE, workerConstructShape: false };

export const ENGINE_FILE = "codebaxEngine.js";
export const TYPESHED_FILE = "typeshed-stdlib.js";
export const TYPESHED_GLOBAL = "codebaxTypeshedStdlib";

/** The hard zero set (documentation and test oracle; the enforcement is structural, see `scanEngine`). */
export const ZERO_SET: readonly string[] = [
  "Worker",
  "SharedWorker",
  "eval",
  "Function",
  "WebAssembly",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "WebTransport",
  "EventSource",
  "sendBeacon",
  "RTCPeerConnection",
  "BroadcastChannel",
  "importScripts",
  "Image",
  "serviceWorker",
];

export type ReviewStatus = "reviewed" | "reviewed-unverified";
export type ReviewedFinding = {
  rule: string;
  detail: string;
  count: number;
  status: ReviewStatus;
  /** Written argument from the bytes for why this finding is inert (or why its reachability is not verified). */
  justification: string;
};
export type LockedFile = { sha256: string; bytes: number };
export type EngineLock = {
  version: 1;
  pyright: { version: string; commit: string };
  build: { pnpm: string; lockfileSha256: string };
  overlaySources: Record<string, string>;
  files: Record<typeof ENGINE_FILE | typeof TYPESHED_FILE, LockedFile>;
  reviewedFindings: ReviewedFinding[];
};
export type Observed = { rule: string; detail: string };

// ---- the closed vocabulary of lockable findings ----

export const HELPER_DETAIL = 'rspack global helper `this||Function("return this")()` guarded by typeof globalThis';
export const FUNCTION_NAME_DETAILS: readonly string[] = [
  "member name assigned a constant",
  "object literal key with a numeric value",
  "Function.prototype.toString.call(x)",
  HELPER_DETAIL,
];
export const CONSTRUCTOR_DETAILS: readonly string[] = [
  "x.constructor operand of a comparison",
  "x.constructor.name operand of a comparison",
];
export const EVAL_STRING_DETAIL = '"eval" operand of a comparison';
export const TIMER_DETAIL = "setTimeout(<non-string expression>, 0)";
export const SHARED_MEMORY_NAMES: readonly string[] = ["SharedArrayBuffer", "Atomics"];

/**
 * Is (rule, detail) in the vocabulary a lock may contain? Nothing in the zero set is here: there is no rule for `Worker`,
 * `fetch`, `eval` calls, `WebAssembly`, imports, or any `Function` construction other than the one helper.
 */
export function isLockable(rule: string, detail: string): boolean {
  switch (rule) {
    case "function-name":
      return FUNCTION_NAME_DETAILS.includes(detail);
    case "constructor-read":
      return CONSTRUCTOR_DETAILS.includes(detail);
    case "string-compare":
      return detail === EVAL_STRING_DETAIL;
    case "timer-call":
      return detail === TIMER_DETAIL;
    case "shared-memory-name":
      return SHARED_MEMORY_NAMES.includes(detail);
    case "unicode-escape":
      return detail.startsWith("regex literal ") || detail.startsWith("string literal ");
    default:
      return false;
  }
}

// ---- helpers ----

const sha256 = (buf: Uint8Array): string => createHash("sha256").update(buf).digest("hex");
const isCompare = (n: ts.Node | undefined): n is ts.BinaryExpression =>
  n !== undefined &&
  ts.isBinaryExpression(n) &&
  (n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
    n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    n.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken ||
    n.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken);
/** Source text made printable ASCII so a lock entry is reviewable: every other character becomes `\u{hex}`. */
const ascii = (s: string): string =>
  [...s].map((c) => (c >= " " && c <= "~" ? c : `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`)).join("");

function parseJs(src: string): { sf: ts.SourceFile; problem?: string } {
  const sf = ts.createSourceFile("engine.js", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const diagnostics = (sf as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics;
  if (!Array.isArray(diagnostics)) return { sf, problem: "parse diagnostics are unavailable" };
  if (diagnostics.length > 0) return { sf, problem: `${diagnostics.length} syntax error(s) while parsing` };
  return { sf };
}

/**
 * The one reviewed `Function` construction: `if("object"==typeof globalThis)return globalThis;try{return this||Function("return this")()}catch(...){...}`.
 * Exact shape: `Function` called with the single literal "return this", the result called with no arguments, as the right
 * operand of `this||`, returned from a `try` block whose preceding sibling statement is the `typeof globalThis` early return.
 */
function isRspackGlobalHelper(id: ts.Identifier): boolean {
  const inner = id.parent;
  if (!ts.isCallExpression(inner) || inner.expression !== id || inner.arguments.length !== 1) return false;
  const arg = inner.arguments[0];
  if (arg === undefined || !ts.isStringLiteral(arg) || arg.text !== "return this") return false;
  const outer = inner.parent;
  if (!ts.isCallExpression(outer) || outer.expression !== inner || outer.arguments.length !== 0) return false;
  const or = outer.parent;
  if (
    !ts.isBinaryExpression(or) ||
    or.operatorToken.kind !== ts.SyntaxKind.BarBarToken ||
    or.right !== outer ||
    or.left.kind !== ts.SyntaxKind.ThisKeyword
  )
    return false;
  const ret = or.parent;
  if (!ts.isReturnStatement(ret) || ret.expression !== or) return false;
  const tryBlock = ret.parent;
  if (!ts.isBlock(tryBlock) || tryBlock.statements.length !== 1) return false;
  const tryStmt = tryBlock.parent;
  if (!ts.isTryStatement(tryStmt) || tryStmt.tryBlock !== tryBlock || tryStmt.catchClause === undefined) return false;
  const holder = tryStmt.parent;
  if (!ts.isBlock(holder)) return false;
  const at = holder.statements.indexOf(tryStmt);
  const guard = at > 0 ? holder.statements[at - 1] : undefined;
  if (guard === undefined || !ts.isIfStatement(guard) || guard.elseStatement !== undefined) return false;
  const c = guard.expression;
  const then = guard.thenStatement;
  return (
    ts.isBinaryExpression(c) &&
    (c.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
      c.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) &&
    ts.isStringLiteral(c.left) &&
    c.left.text === "object" &&
    ts.isTypeOfExpression(c.right) &&
    ts.isIdentifier(c.right.expression) &&
    c.right.expression.text === "globalThis" &&
    ts.isReturnStatement(then) &&
    then.expression !== undefined &&
    ts.isIdentifier(then.expression) &&
    then.expression.text === "globalThis"
  );
}

export type EngineScan = { observed: Observed[]; violations: string[]; helperSites: number; problem?: string };

/** Classify one engine file. `observed` is the multiset input; `violations` fail whatever the lock says. */
export function scanEngine(src: string): EngineScan {
  const { sf, problem } = parseJs(src);
  if (problem !== undefined) return { observed: [], violations: [], helperSites: 0, problem };
  const observed: Observed[] = [];
  const violations: string[] = [];
  let helperSites = 0;
  const markers = { createLanguageService: false, SyntaxKind: false, versionLiteral: false };
  const bad = (node: ts.Node, why: string): void => {
    violations.push(`${why} @${node.getStart()}`);
  };
  const stack: ts.Node[] = [sf];
  while (stack.length > 0) {
    const node = stack.pop() as ts.Node;
    const found: Finding[] = [];
    classify(node, found, markers, "", ENGINE_PROFILE);
    for (const f of found) classifyFinding(node, f, observed, bad, () => helperSites++);
    classifyExtras(node, observed, bad);
    ts.forEachChild(node, (c) => {
      stack.push(c);
    });
  }
  if (helperSites > 1)
    violations.push(`more than one rspack global helper site (${helperSites}); exactly one is enumerated`);
  return { observed, violations, helperSites };
}

function classifyFinding(
  node: ts.Node,
  f: Finding,
  observed: Observed[],
  bad: (n: ts.Node, why: string) => void,
  onHelper: () => void,
): void {
  const p = node.parent;
  if (f.rule === "reference" && ts.isIdentifier(node) && node.text === "Function") {
    if (isRspackGlobalHelper(node)) {
      onHelper();
      observed.push({ rule: "function-name", detail: HELPER_DETAIL });
    } else if (f.exemption === "function-enum-member-name")
      observed.push({ rule: "function-name", detail: "member name assigned a constant" });
    else if (f.exemption === "function-prototype-toString")
      observed.push({ rule: "function-name", detail: "Function.prototype.toString.call(x)" });
    else if (p !== undefined && ts.isPropertyAssignment(p) && p.name === node && ts.isNumericLiteral(p.initializer))
      observed.push({ rule: "function-name", detail: "object literal key with a numeric value" });
    else bad(node, "zero set: Function other than the enumerated helper and inert data shapes");
    return;
  }
  if (f.rule === "string" && ts.isStringLiteralLike(node) && node.text === "eval" && isCompare(p)) {
    observed.push({ rule: "string-compare", detail: EVAL_STRING_DETAIL });
    return;
  }
  if (f.rule === "constructor read" && ts.isPropertyAccessExpression(node) && p !== undefined) {
    if (isCompare(p)) {
      observed.push({ rule: "constructor-read", detail: "x.constructor operand of a comparison" });
      return;
    }
    if (ts.isPropertyAccessExpression(p) && p.expression === node && p.name.text === "name" && isCompare(p.parent)) {
      observed.push({ rule: "constructor-read", detail: "x.constructor.name operand of a comparison" });
      return;
    }
  }
  bad(node, `zero set or unreviewed construct (${f.rule}): ${f.detail}`);
}

function classifyExtras(node: ts.Node, observed: Observed[], bad: (n: ts.Node, why: string) => void): void {
  if (ts.isIdentifier(node) && SHARED_MEMORY_NAMES.includes(node.text))
    observed.push({ rule: "shared-memory-name", detail: node.text });
  if (
    (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
    ts.isIdentifier(node.expression) &&
    (node.expression.text === "setTimeout" || node.expression.text === "setInterval")
  ) {
    const [first, second] = node.arguments ?? [];
    const timerOk =
      node.expression.text === "setTimeout" &&
      ts.isCallExpression(node) &&
      node.arguments.length === 2 &&
      first !== undefined &&
      !ts.isStringLiteralLike(first) &&
      !ts.isTemplateExpression(first) &&
      second !== undefined &&
      ts.isNumericLiteral(second) &&
      second.text === "0";
    if (timerOk) observed.push({ rule: "timer-call", detail: TIMER_DETAIL });
    else bad(node, `unreviewed timer call: ${node.getText().slice(0, 80)}`);
  }
  if (ts.isRegularExpressionLiteral(node) && /\\u/i.test(node.text))
    observed.push({ rule: "unicode-escape", detail: `regex literal ${ascii(node.text)}` });
  if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && /\\u/i.test(node.getText()))
    observed.push({ rule: "unicode-escape", detail: `string literal ${ascii(node.getText())}` });
}

// ---- the typeshed data module ----

/** `typeshed-stdlib.js` must be exactly `self.codebaxTypeshedStdlib = { "<path>": "<text>", ... };`. Returns problems (empty = data). */
export function checkTypeshedData(src: string): string[] {
  const { sf, problem } = parseJs(src);
  if (problem !== undefined) return [`typeshed module: ${problem}`];
  if (sf.statements.length !== 1) return [`typeshed module: ${sf.statements.length} statements, expected exactly 1`];
  const stmt = sf.statements[0];
  const expr = stmt !== undefined && ts.isExpressionStatement(stmt) ? stmt.expression : undefined;
  if (expr === undefined || !ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
    return ["typeshed module: the statement is not an assignment"];
  const left = expr.left;
  if (
    !ts.isPropertyAccessExpression(left) ||
    !ts.isIdentifier(left.expression) ||
    left.expression.text !== "self" ||
    left.name.text !== TYPESHED_GLOBAL
  )
    return [`typeshed module: the assignment target is not self.${TYPESHED_GLOBAL}`];
  const obj = expr.right;
  if (!ts.isObjectLiteralExpression(obj)) return ["typeshed module: the assigned value is not an object literal"];
  const problems: string[] = [];
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteral(prop.name) || !ts.isStringLiteral(prop.initializer)) {
      problems.push(`typeshed module: a member at ${prop.getStart()} is not "string": "string"`);
      if (problems.length >= 5) break;
    }
  }
  if (obj.properties.length === 0) problems.push("typeshed module: the object literal is empty");
  return problems;
}

// ---- lock validation and verification ----

const HEX64 = /^[0-9a-f]{64}$/;
export function validateLock(lock: EngineLock): string[] {
  const errors: string[] = [];
  const l = lock as unknown as Record<string, unknown> | null;
  if (l === null || typeof l !== "object" || l.version !== 1) return ["lock: version must be 1"];
  for (const name of [ENGINE_FILE, TYPESHED_FILE] as const) {
    const f = lock.files?.[name];
    if (f === undefined || !HEX64.test(f.sha256) || !Number.isInteger(f.bytes) || f.bytes <= 0)
      errors.push(`lock: files.${name} needs a lowercase sha256 and a positive integer byte size`);
  }
  if (!Array.isArray(lock.reviewedFindings)) return [...errors, "lock: reviewedFindings must be an array"];
  const seen = new Set<string>();
  for (const r of lock.reviewedFindings) {
    const key = JSON.stringify([r.rule, r.detail]);
    if (!isLockable(r.rule, r.detail))
      errors.push(
        `lock: reviewedFindings may not list (${r.rule}) ${r.detail}: not in the lockable vocabulary (zero set)`,
      );
    if (seen.has(key)) errors.push(`lock: duplicate reviewed finding (${r.rule}) ${r.detail}`);
    seen.add(key);
    if (!Number.isInteger(r.count) || r.count < 1) errors.push(`lock: (${r.rule}) ${r.detail} needs a positive count`);
    if (typeof r.justification !== "string" || r.justification.trim().length < 40)
      errors.push(`lock: (${r.rule}) ${r.detail} needs a written justification`);
    if (r.rule === "shared-memory-name" && r.status !== "reviewed-unverified")
      errors.push(`lock: (${r.rule}) ${r.detail} reachability is unverified and must say so`);
    if (r.detail === HELPER_DETAIL && r.count !== 1)
      errors.push("lock: the rspack global helper is enumerated with count exactly 1");
  }
  return errors;
}

export type Verdict = {
  ok: boolean;
  errors: string[];
  files: Record<string, { sha256: string; bytes: number } | undefined>;
  observed: { rule: string; detail: string; count: number }[];
};

function tally(items: readonly Observed[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const o of items) {
    const k = JSON.stringify([o.rule, o.detail]);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

/** Verify the two built files in `dir` (the `dist/codebax` directory) against `lock`. Reads bytes only; executes nothing. */
export function verifyPyEngine(dir: string, lock: EngineLock): Verdict {
  const errors = validateLock(lock);
  const files: Verdict["files"] = {};
  const texts: Record<string, string | undefined> = {};
  for (const name of [ENGINE_FILE, TYPESHED_FILE] as const) {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) {
      errors.push(`${name}: missing from ${dir}`);
      continue;
    }
    const buf = fs.readFileSync(p);
    const actual = { sha256: sha256(buf), bytes: buf.length };
    files[name] = actual;
    const want = lock.files?.[name];
    if (want !== undefined) {
      if (actual.sha256 !== want.sha256) errors.push(`${name}: sha256 ${actual.sha256} != locked ${want.sha256}`);
      if (actual.bytes !== want.bytes) errors.push(`${name}: ${actual.bytes} bytes != locked ${want.bytes}`);
    }
    texts[name] = buf.toString("utf8");
  }
  const observedCounts = new Map<string, number>();
  const engine = texts[ENGINE_FILE];
  if (engine !== undefined) {
    const scan = scanEngine(engine);
    if (scan.problem !== undefined) errors.push(`${ENGINE_FILE}: cannot be verified: ${scan.problem}`);
    for (const v of scan.violations) errors.push(`${ENGINE_FILE}: ${v}`);
    for (const [k, n] of tally(scan.observed)) observedCounts.set(k, n);
    const locked = new Map<string, number>();
    for (const r of lock.reviewedFindings ?? []) locked.set(JSON.stringify([r.rule, r.detail]), r.count);
    for (const k of new Set([...observedCounts.keys(), ...locked.keys()])) {
      const got = observedCounts.get(k) ?? 0;
      const want = locked.get(k) ?? 0;
      if (got !== want) {
        const [rule, detail] = JSON.parse(k) as [string, string];
        errors.push(`${ENGINE_FILE}: finding (${rule}) ${detail}: observed ${got}, locked ${want}`);
      }
    }
  }
  const typeshed = texts[TYPESHED_FILE];
  if (typeshed !== undefined) for (const p of checkTypeshedData(typeshed)) errors.push(`${TYPESHED_FILE}: ${p}`);
  const observed = [...observedCounts].map(([k, count]) => {
    const [rule, detail] = JSON.parse(k) as [string, string];
    return { rule, detail, count };
  });
  return { ok: errors.length === 0, errors, files, observed };
}

// ---- CLI: node scripts/pyEngine.ts <dir> [--lock <file>] [--report <file>] ----

const DEFAULT_LOCK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "py-engine.lock.json");

export function main(argv: readonly string[]): number {
  const dir = argv[0];
  const flag = (n: string): string | undefined => {
    const i = argv.indexOf(n);
    return i === -1 ? undefined : argv[i + 1];
  };
  if (dir === undefined || dir.startsWith("--") || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    console.error("usage: node scripts/pyEngine.ts <dist/codebax dir> [--lock <file>] [--report <file>]");
    return 2;
  }
  let lock: EngineLock;
  try {
    lock = JSON.parse(fs.readFileSync(flag("--lock") ?? DEFAULT_LOCK, "utf8")) as EngineLock;
  } catch (e) {
    console.error(`unreadable lock: ${(e as Error).message}`);
    return 2;
  }
  const verdict = verifyPyEngine(dir, lock);
  const report = flag("--report");
  if (report !== undefined) fs.writeFileSync(report, `${JSON.stringify(verdict, null, 2)}\n`);
  for (const [name, f] of Object.entries(verdict.files)) console.log(`${name}: sha256 ${f?.sha256} ${f?.bytes} B`);
  for (const o of verdict.observed) console.log(`finding (${o.rule}) ${o.detail}: ${o.count}`);
  for (const e of verdict.errors) console.log(`FAIL ${e}`);
  console.log(
    verdict.ok ? "PASS py-engine verification" : `FAIL py-engine verification: ${verdict.errors.length} problem(s)`,
  );
  return verdict.ok ? 0 : 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exit(main(process.argv.slice(2)));
