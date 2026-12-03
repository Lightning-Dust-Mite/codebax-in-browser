// Syntax-aware lint of the offscreen bundle (CIB-28, ADR-0002 addendum). Build-time only: this file is NOT shipped, which is why it may
// import `typescript` (the shipped-source boundary gate scans entrypoints/ and src/, not scripts/).
//
// The chunk is PARSED (the repo's own `typescript` dependency, no new package) and classified by syntax node. Every name on the ban
// list is a finding wherever it appears (identifier, member name, string, folded string); a finding that is provably inert data in ONE
// exact shape of the pinned TypeScript compiler is an exemption candidate. Candidates are honoured only when the installed compiler
// matches the pin (version, lockfile integrity, sha256 of lib/typescript.js, one real path), the chunk carries the compiler's markers,
// and each shape occurs exactly the expected number of times. Everything else fails closed. The offscreen chunk must be
// self-contained: every import or export-from and every import() is a finding, so no other file can be reached from it.
//
// LIMITS (see ADR-0002 addendum): this is a static lint of an artifact we produced, not a sandbox and not a proof. Aliasing of a
// computed name (`const k="Func"+x; g[k]`), data flow, and the residual list in the addendum are not detected.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import { PY_ENGINE_URLS, PY_WORKER_FILE } from "../src/indexer/py/pyWorkerFiles.ts";

/** The one compiler build the exemptions were reviewed against. A different version or file content fails closed. */
export const TYPESCRIPT_PIN = {
  version: "5.9.3",
  librarySha256: "3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675",
  /** `integrity` of typescript@5.9.3 in pnpm-lock.yaml (the registry tarball hash, enforced by the frozen-lockfile install). */
  lockIntegrity: "sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==",
} as const;
export type CompilerIdentity = {
  version: string;
  librarySha256: string;
  lockIntegrity?: string;
  consistentPath?: boolean;
  /** sha256 of the typescript SOURCE the bundler actually loaded for this chunk (scripts/typescriptSourceReport.ts), when bound. */
  bundledSha256?: string;
};

export type ExemptionId =
  | "node-core-extras"
  | "escapedText-eval"
  | "function-enum-member-name"
  | "function-enum-reverse-literal"
  | "function-name-argument"
  | "function-case-label"
  | "function-prototype-toString"
  | "superCall-destructure-direct"
  | "superCall-destructure-parent";
/** The one shape the pyWorker profile honours: the worker's single `importScripts(<the two pinned literals>)` call. */
export type PyWorkerExemptionId = "pyworker-import-scripts";
/**
 * The one shape the offscreen profile honours for `Worker` (ADR-0010 decision 5, founder decision 2026-12-04, Option A): the single
 * construction `new Worker("/pyWorker.js")`. A live capability, unlike the inert compiler shapes, so it is bound to an identity.
 */
export type OffscreenWorkerExemptionId = "offscreen-py-worker-construct";
/** The root-relative URL the one approved construction passes, derived from the shared constant so it cannot drift from the built file. */
export const PY_WORKER_URL = `/${PY_WORKER_FILE}`;
/** Exact exemption set of the pyWorker profile. Disjoint from `EXPECTED_EXEMPTIONS`: ids are never shared across profiles. */
export const PY_WORKER_EXPECTED_EXEMPTIONS: Readonly<Record<PyWorkerExemptionId, number>> = {
  "pyworker-import-scripts": 1,
};
/** Exact number of times each reviewed shape occurs in the minified compiler. A different count means the compiler changed. */
export const EXPECTED_EXEMPTIONS: Readonly<Record<ExemptionId, number>> = {
  "node-core-extras": 1,
  "escapedText-eval": 2,
  "function-enum-member-name": 4,
  "function-enum-reverse-literal": 3,
  "function-name-argument": 4,
  "function-case-label": 1,
  "function-prototype-toString": 1,
  "superCall-destructure-direct": 1,
  "superCall-destructure-parent": 1,
};
/**
 * Exact exemption set of the offscreen profile: the compiler's nine inert-data ids plus the one approved Worker construction. The
 * construction is honoured only against a verified `pyWorker.js` (see `OffscreenLintContext`); counts are exact per id.
 */
export const OFFSCREEN_EXPECTED_EXEMPTIONS: Readonly<Record<ExemptionId | OffscreenWorkerExemptionId, number>> = {
  ...EXPECTED_EXEMPTIONS,
  "offscreen-py-worker-construct": 1,
};
/** The four `node:`-only module names the compiler lists as data (`new Set([...])`), in source order. */
export const NODE_CORE_EXTRAS: readonly string[] = ["node:sea", "node:sqlite", "node:test", "node:test/reporters"];

/**
 * A lint profile judges ONE file by its own rules (ADR-0010 decision 5). `compilerShapes` turns on the reviewed inert-data shapes of
 * the pinned TypeScript compiler in the scan; `expected` is the profile's OWN exemption-id set with the exact count of each. A finding
 * whose id is not in `expected` is an error in that profile, so a shape added for one profile is never honoured in another.
 */
export type LintProfile = {
  readonly label: string;
  readonly compilerShapes: boolean;
  /** Recognise the pyWorker's identity-bound `importScripts` call shape. Off everywhere else: an `importScripts` is then an error. */
  readonly importScriptsShape: boolean;
  /** Recognise the offscreen document's single `new Worker("/pyWorker.js")` shape, and refuse a `with` statement (it could redirect it). */
  readonly workerConstructShape: boolean;
  /** A classic (non-module) script: `import.meta` is a finding. */
  readonly classicScript: boolean;
  readonly expected: Readonly<Record<string, number>>;
};
/** The offscreen chunk: the bundled pinned compiler (nine reviewed ids) and the one `new Worker("/pyWorker.js")` (ADR-0010, Option A). */
export const OFFSCREEN_PROFILE: LintProfile = {
  label: "offscreen bundle",
  compilerShapes: true,
  importScriptsShape: false,
  workerConstructShape: true,
  classicScript: false,
  expected: OFFSCREEN_EXPECTED_EXEMPTIONS,
};
/** `pyWorker.js`: the full ban list, no compiler shapes, and exactly one identity-bound `importScripts` call. */
export const PY_WORKER_PROFILE: LintProfile = {
  label: "pyWorker bundle",
  compilerShapes: false,
  importScriptsShape: true,
  workerConstructShape: false,
  classicScript: true,
  expected: PY_WORKER_EXPECTED_EXEMPTIONS,
};

// A reference to these names anywhere (identifier, member name, string, folded string) is a finding.
const BANNED: readonly string[] = [
  "eval",
  "Function",
  "Worker",
  "SharedWorker",
  "importScripts",
  "WebAssembly",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "WebTransport",
  "EventSource",
  "sendBeacon",
  "RTCPeerConnection",
  "BroadcastChannel",
  "Image",
  "serviceWorker",
];
const NODE_MODULE = /^node:[\w/]+$/;
const BAD_ELEMENTS = ["script", "iframe", "link", "object", "embed", "img", "form", "base", "meta"];
const isBannedValue = (v: string): boolean => BANNED.includes(v) || NODE_MODULE.test(v);

export type Finding = {
  rule: string;
  detail: string;
  exemption?: ExemptionId | PyWorkerExemptionId | OffscreenWorkerExemptionId;
  instance?: number;
};
export type Scan = {
  findings: Finding[];
  markers: { createLanguageService: boolean; SyntaxKind: boolean; versionLiteral: boolean };
  parseProblem?: string;
};

const isStringish = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
const unparen = (n: ts.Node): ts.Node => {
  let cur = n;
  while (ts.isParenthesizedExpression(cur)) cur = cur.expression;
  return cur;
};
function isPureAccessChain(n: ts.Expression): boolean {
  let cur = n;
  while (ts.isPropertyAccessExpression(cur)) cur = cur.expression;
  return ts.isIdentifier(cur);
}

/**
 * Constant string value of an expression built only from literals: string/template literals, `+`, template substitutions,
 * `String.fromCharCode(<numbers>)` and `[<const strings>].join(<const>)`. Null otherwise. Recursion follows the left spine
 * iteratively; nesting elsewhere is bounded by the source's own shape and a failure there throws (the build fails, never passes).
 */
export function constString(n: ts.Node): string | null {
  const node = unparen(n);
  if (isStringish(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) {
      const v = constString(span.expression);
      if (v === null) return null;
      out += v + span.literal.text;
    }
    return out;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const parts: ts.Node[] = [];
    let cur: ts.Node = node;
    while (ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      parts.push(cur.right);
      cur = cur.left;
    }
    parts.push(cur);
    let out = "";
    for (const part of parts.reverse()) {
      const v = constString(part);
      if (v === null) return null;
      out += v;
    }
    return out;
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const callee = node.expression;
    if (
      callee.name.text === "fromCharCode" &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "String"
    ) {
      const codes = node.arguments.map((a) => (ts.isNumericLiteral(a) ? Number(a.text) : Number.NaN));
      return codes.length > 0 && codes.every((c) => Number.isInteger(c) && c >= 0 && c <= 0x10ffff)
        ? String.fromCodePoint(...codes)
        : null;
    }
    const recv = unparen(callee.expression);
    if (callee.name.text === "join" && ts.isArrayLiteralExpression(recv) && node.arguments.length <= 1) {
      const sep = node.arguments[0] === undefined ? "," : constString(node.arguments[0]);
      const items = recv.elements.map((e) => constString(e));
      return sep === null || items.some((i) => i === null) ? null : items.join(sep);
    }
  }
  return null;
}
const isFoldNode = (n: ts.Node): boolean =>
  ts.isTemplateExpression(n) ||
  (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) ||
  (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression));
const isPlus = (n: ts.Node | undefined): boolean =>
  n !== undefined && ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken;

/** `new Set([`node:sea`,`node:sqlite`,`node:test`,`node:test/reporters`])` exactly: returns the array position, else undefined. */
function nodeCoreExtrasShape(lit: ts.Node): number | undefined {
  const arr = lit.parent;
  if (!arr || !ts.isArrayLiteralExpression(arr)) return undefined;
  const call = arr.parent;
  if (
    !call ||
    !ts.isNewExpression(call) ||
    !ts.isIdentifier(call.expression) ||
    call.expression.text !== "Set" ||
    call.arguments?.length !== 1 ||
    call.arguments[0] !== arr
  )
    return undefined;
  const values = arr.elements.map((e) => (isStringish(e) ? e.text : null));
  if (values.length !== NODE_CORE_EXTRAS.length || values.some((v, i) => v !== NODE_CORE_EXTRAS[i])) return undefined;
  return arr.getStart();
}

/** `<access chain>.escapedText === `eval``: an identifier-property comparison, never a call or a property key. */
function escapedTextEvalShape(lit: ts.Node): number | undefined {
  const cmp = lit.parent;
  if (
    !cmp ||
    !ts.isBinaryExpression(cmp) ||
    cmp.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    cmp.right !== lit
  )
    return undefined;
  const left = cmp.left;
  if (!ts.isPropertyAccessExpression(left) || left.name.text !== "escapedText" || !isPureAccessChain(left.expression))
    return undefined;
  return lit.getStart();
}

const isAssign = (n: ts.Node | undefined): n is ts.BinaryExpression =>
  n !== undefined && ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken;
const isPlainConstant = (n: ts.Node): boolean =>
  ts.isNumericLiteral(n) ||
  isStringish(n) ||
  n.kind === ts.SyntaxKind.TrueKeyword ||
  n.kind === ts.SyntaxKind.FalseKeyword ||
  (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken && ts.isNumericLiteral(n.operand));

/** Reviewed inert-data shapes of the name `Function` in the minified compiler. Returns the exemption and an instance key. */
function functionShape(node: ts.Node): { id: ExemptionId; instance: number } | undefined {
  const p = node.parent;
  if (!p) return undefined;
  const at = node.getStart();
  if (ts.isIdentifier(node)) {
    // `e.Function=16` / `e.Function=`__function``: a member name assigned a plain constant.
    if (ts.isPropertyAccessExpression(p) && p.name === node && isAssign(p.parent) && p.parent.left === p) {
      const rhs = p.parent.right;
      if ((ts.isNumericLiteral(rhs) || isStringish(rhs)) && isPureAccessChain(p.expression))
        return { id: "function-enum-member-name", instance: at };
    }
    // `Function.prototype.toString.call(e)`: only these four property hops, as the callee of a call.
    if (ts.isPropertyAccessExpression(p) && p.expression === node && p.name.text === "prototype") {
      const m = p.parent;
      const c =
        m && ts.isPropertyAccessExpression(m) && m.expression === p && m.name.text === "toString"
          ? m.parent
          : undefined;
      const call =
        c && ts.isPropertyAccessExpression(c) && c.expression === m && c.name.text === "call" ? c.parent : undefined;
      if (call && ts.isCallExpression(call) && call.expression === c)
        return { id: "function-prototype-toString", instance: at };
    }
    return undefined;
  }
  if (!isStringish(node)) return undefined;
  // enum reverse mapping: `e[e.Function=16]=`Function``.
  if (isAssign(p) && p.right === node && ts.isElementAccessExpression(p.left)) {
    const arg = p.left.argumentExpression;
    if (isAssign(arg) && ts.isPropertyAccessExpression(arg.left) && ts.isNumericLiteral(arg.right))
      return { id: "function-enum-reverse-literal", instance: at };
  }
  if (ts.isCaseClause(p) && p.expression === node) return { id: "function-case-label", instance: at };
  // a type name handed to a local helper or to `createIdentifier`: `Gy(`Function`,0,!0)`, `t.createIdentifier(`Function`)`.
  if (ts.isCallExpression(p) && p.arguments[0] === node) {
    const callee = p.expression;
    const okCallee =
      ts.isIdentifier(callee) || (ts.isPropertyAccessExpression(callee) && callee.name.text === "createIdentifier");
    if (okCallee && p.arguments.slice(1).every(isPlainConstant)) return { id: "function-name-argument", instance: at };
  }
  return undefined;
}

/**
 * `importScripts("/pyright/codebaxEngine.js", "/pyright/typeshed-stdlib.js")` exactly: the identifier is the BARE callee of a plain
 * call (not parenthesized, optional-chained, a member, `new`, spread or aliased) with exactly the two pinned literals in order. The
 * minifier may emit a literal as a template without substitutions, which is the same value. A shadowing declaration of the name is
 * itself a finding (a declaration name is never this shape), so a local `importScripts` cannot borrow the exemption.
 */
function importScriptsShape(node: ts.Identifier): { id: PyWorkerExemptionId; instance: number } | undefined {
  const call = node.parent;
  if (!call || !ts.isCallExpression(call) || call.expression !== node || call.questionDotToken !== undefined)
    return undefined;
  if (call.arguments.length !== PY_ENGINE_URLS.length) return undefined;
  const pinned = call.arguments.every((a, i) => isStringish(a) && a.text === PY_ENGINE_URLS[i]);
  return pinned ? { id: "pyworker-import-scripts", instance: node.getStart() } : undefined;
}

/**
 * `new Worker("/pyWorker.js")` exactly: the identifier is the direct callee of a `new` (not parenthesized, not a member, not an
 * optional chain, not a plain call) with exactly one argument, a string (or substitution-free template) literal equal to the pinned
 * URL; no options argument, no spread. A declaration or any other reference of the name is a finding of its own with no exemption, so
 * a shadowed `Worker` cannot borrow this shape.
 */
function workerConstructShape(node: ts.Identifier): { id: OffscreenWorkerExemptionId; instance: number } | undefined {
  const site = node.parent;
  if (!site || !ts.isNewExpression(site) || site.expression !== node) return undefined;
  const args = site.arguments;
  if (args === undefined || args.length !== 1) return undefined;
  const [url] = args;
  return url !== undefined && isStringish(url) && url.text === PY_WORKER_URL
    ? { id: "offscreen-py-worker-construct", instance: node.getStart() }
    : undefined;
}

function finding(
  detail: string,
  rule: string,
  shape?: { id: ExemptionId | PyWorkerExemptionId | OffscreenWorkerExemptionId; instance: number },
): Finding {
  return { rule, detail, ...(shape === undefined ? {} : { exemption: shape.id, instance: shape.instance }) };
}

export function classify(
  node: ts.Node,
  out: Finding[],
  markers: Scan["markers"],
  version: string,
  profile: LintProfile,
): void {
  if (ts.isIdentifier(node)) {
    if (node.text === "createLanguageService") markers.createLanguageService = true;
    if (node.text === "SyntaxKind") markers.SyntaxKind = true;
    if (BANNED.includes(node.text))
      out.push(
        finding(
          `reference to ${node.text}`,
          "reference",
          node.text === "Function" && profile.compilerShapes
            ? functionShape(node)
            : node.text === "importScripts" && profile.importScriptsShape
              ? importScriptsShape(node)
              : node.text === "Worker" && profile.workerConstructShape
                ? workerConstructShape(node)
                : undefined,
        ),
      );
    return;
  }
  if (isStringish(node)) {
    const v = node.text;
    if (v === version) markers.versionLiteral = true;
    if (BANNED.includes(v)) {
      const shape = !profile.compilerShapes
        ? undefined
        : v === "Function"
          ? functionShape(node)
          : v === "eval"
            ? ((i) => (i === undefined ? undefined : { id: "escapedText-eval" as const, instance: i }))(
                escapedTextEvalShape(node),
              )
            : undefined;
      out.push(finding(`string "${v}"`, "string", shape));
    } else if (NODE_MODULE.test(v)) {
      const i = profile.compilerShapes ? nodeCoreExtrasShape(node) : undefined;
      out.push(
        finding(
          `node: module name "${v}"`,
          "node module",
          i === undefined ? undefined : { id: "node-core-extras", instance: i },
        ),
      );
    }
    return;
  }
  if (isFoldNode(node) && !isPlus(node.parent)) {
    const v = constString(node);
    if (v !== null && !isStringish(node) && isBannedValue(v))
      out.push(finding(`constant expression building "${v}"`, "folded string"));
  }
  if (profile.workerConstructShape && ts.isWithStatement(node))
    out.push(finding("with statement is not allowed: it could redirect the approved Worker construction", "with"));
  classifyConstructorAccess(node, out, profile);
  if (ts.isTaggedTemplateExpression(node)) classifyTag(node, out);
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) classifyCall(node, out);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) classifyAssign(node, out);
  if (profile.classicScript && ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword)
    out.push(finding("import.meta is not allowed: the file must be a classic script", "import meta"));
  if (
    profile.classicScript &&
    (ts.isExportAssignment(node) ||
      (ts.isExportDeclaration(node) && !node.moduleSpecifier) ||
      (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)))
  )
    out.push(finding("export is not allowed: the file must be a classic script", "export"));
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
    out.push(finding("import() is not allowed: the offscreen chunk must be self-contained", "dynamic import"));
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    if (node.moduleSpecifier)
      out.push(
        finding(
          `import/export from ${node.moduleSpecifier.getText()}: the offscreen chunk must be self-contained`,
          "static import",
        ),
      );
    return;
  }
  if (ts.isImportEqualsDeclaration(node)) out.push(finding("import = require() is not allowed", "static import"));
}

/**
 * Any READ of a `constructor` member is a finding, whatever happens to it afterwards (called, tagged, constructed, aliased, passed to
 * `call`/`apply`/`Reflect.apply`): `x.constructor`, `x["constructor"]`, a folded string key, and a destructured `{constructor: C}`.
 * An object literal key or a string compared with `===` is not a read. The compiler's own `{constructor, superCall} = r` is one
 * exact reviewed shape.
 */
function classifyConstructorAccess(node: ts.Node, out: Finding[], profile: LintProfile): void {
  if (ts.isPropertyAccessExpression(node) && node.name.text === "constructor")
    out.push(finding("read of a .constructor member (Function constructor access)", "constructor read"));
  else if (ts.isElementAccessExpression(node) && constString(node.argumentExpression) === "constructor")
    out.push(finding('read of ["constructor"] (Function constructor access)', "constructor read"));
  else if (
    ts.isObjectLiteralExpression(node) &&
    isAssign(node.parent) &&
    node.parent.left === node &&
    node.properties.some(
      (p) =>
        p.name !== undefined &&
        (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) &&
        p.name.text === "constructor",
    )
  )
    out.push(finding("assignment-destructured constructor member (Function constructor access)", "constructor read"));
  else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const key = node.propertyName ?? node.name;
    const keyText = ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : undefined;
    if (keyText !== "constructor") return;
    const site = profile.compilerShapes ? superCallSite(node.parent) : undefined;
    out.push(
      finding(
        "destructured constructor member (Function constructor access)",
        "constructor read",
        site === undefined ? undefined : { id: site, instance: node.parent.getStart() },
      ),
    );
  }
}

// ---- the compiler's `let{constructor:i,superCall:a}=r` (two sites): exempt only when every USE of the bound names is reviewed ----

const isFnWithBody = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionLike(n) && "body" in n && n.body !== undefined;
const functionDeclsCache = new WeakMap<ts.SourceFile, Map<string, ts.FunctionDeclaration[]>>();

function functionDeclarations(sf: ts.SourceFile, name: string): ts.FunctionDeclaration[] {
  let map = functionDeclsCache.get(sf);
  if (map === undefined) {
    map = new Map();
    const stack: ts.Node[] = [sf];
    while (stack.length > 0) {
      const n = stack.pop() as ts.Node;
      if (ts.isFunctionDeclaration(n) && n.name !== undefined)
        map.set(n.name.text, [...(map.get(n.name.text) ?? []), n]);
      ts.forEachChild(n, (c) => {
        stack.push(c);
      });
    }
    functionDeclsCache.set(sf, map);
  }
  return map.get(name) ?? [];
}

/** Does this identifier DECLARE a binding (parameter, variable, binding element, function, class, catch variable)? */
function isDeclarationName(id: ts.Identifier): boolean {
  const p = id.parent;
  if (!p) return false;
  return (
    (ts.isParameter(p) ||
      ts.isVariableDeclaration(p) ||
      ts.isBindingElement(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isFunctionExpression(p) ||
      ts.isClassDeclaration(p) ||
      ts.isClassExpression(p)) &&
    p.name === id
  );
}

/** Is this identifier a name in a non-reference position (`x.NAME`, `{NAME: v}`, a method or property name, `{NAME: pattern}`)? */
function isNonReferenceName(id: ts.Identifier): boolean {
  const p = id.parent;
  if (!p) return false;
  if (ts.isPropertyAccessExpression(p)) return p.name === id;
  if (ts.isBindingElement(p)) return p.propertyName === id;
  return (
    (ts.isPropertyAssignment(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isGetAccessor(p) ||
      ts.isSetAccessor(p)) &&
    p.name === id
  );
}

/** Declarations and references of `name` inside `root` (nested functions and blocks included: no scope analysis, shadowing is a failure). */
function bindingsAndReferences(root: ts.Node, name: string): { declarations: number; references: ts.Identifier[] } {
  let declarations = 0;
  const references: ts.Identifier[] = [];
  const stack: ts.Node[] = [root];
  while (stack.length > 0) {
    const n = stack.pop() as ts.Node;
    if (ts.isIdentifier(n) && n.text === name) {
      if (isDeclarationName(n)) declarations++;
      else if (!isNonReferenceName(n)) references.push(n);
    }
    ts.forEachChild(n, (c) => {
      stack.push(c);
    });
  }
  return { declarations, references };
}

const isDirectArgument = (id: ts.Node, call: ts.Node | undefined): call is ts.CallExpression =>
  call !== undefined && ts.isCallExpression(call) && call.arguments.some((a) => a === id) && call.expression !== id;

/** A parameter of `fn` that is only ever handed on as a plain call argument (never called, tagged, constructed, returned, aliased, spread). */
function parameterOnlyPassedOn(fn: ts.FunctionDeclaration, index: number): boolean {
  const param = fn.parameters[index];
  if (!param || !ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken || !fn.body) return false;
  const { declarations, references } = bindingsAndReferences(fn, param.name.text);
  return declarations === 1 && references.every((r) => isDirectArgument(r, r.parent));
}

/** The reviewed kinds of use of one bound name: `arg` or `parent-arg`; undefined if any use is not a reviewed shape. */
function useKinds(fn: ts.Node, name: string, others: readonly string[]): string[] | undefined {
  const { declarations, references } = bindingsAndReferences(fn, name);
  if (declarations !== 1) return undefined;
  const sf = fn.getSourceFile();
  const kinds: string[] = [];
  for (const ref of references.sort((x, y) => x.getStart() - y.getStart())) {
    const p = ref.parent;
    if (
      isDirectArgument(ref, p) &&
      ts.isIdentifier(p.expression) &&
      !others.includes(p.expression.text) &&
      !BANNED.includes(p.expression.text)
    ) {
      const index = p.arguments.indexOf(ref);
      const decls = functionDeclarations(sf, p.expression.text);
      if (decls.length === 0 || !decls.every((d) => parameterOnlyPassedOn(d, index))) return undefined;
      kinds.push("arg");
    } else if (
      p !== undefined &&
      ts.isPropertyAccessExpression(p) &&
      p.expression === ref &&
      p.name.text === "parent" &&
      isDirectArgument(p, p.parent)
    )
      kinds.push("parent-arg");
    else return undefined;
  }
  return kinds;
}

/**
 * `let{constructor:i,superCall:a}=r` where `r` is a plain variable. Inert only if the bound names are used exactly as the compiler
 * uses them: each reference is a plain argument of a call to a named function whose parameter is itself only passed on, or the
 * object of a `.parent` read that is a plain argument. Any other use (called, tagged, `new`, `.call/.apply/.bind`, alias, return,
 * array/object element, assignment, spread, `Reflect.*`/`Object.*` argument, a rebinding or shadowing of the name) makes the
 * destructure an error. Returns the exemption for the reviewed use signature, else undefined.
 */
function superCallSite(
  pattern: ts.ObjectBindingPattern,
): "superCall-destructure-direct" | "superCall-destructure-parent" | undefined {
  const [first, second] = pattern.elements;
  const decl = pattern.parent;
  if (
    pattern.elements.length !== 2 ||
    first === undefined ||
    second === undefined ||
    !pattern.elements.every(
      (e) => ts.isIdentifier(e.name) && e.propertyName !== undefined && !e.initializer && !e.dotDotDotToken,
    ) ||
    !ts.isIdentifier(first.propertyName as ts.Node) ||
    (first.propertyName as ts.Identifier).text !== "constructor" ||
    !ts.isIdentifier(second.propertyName as ts.Node) ||
    (second.propertyName as ts.Identifier).text !== "superCall" ||
    !ts.isVariableDeclaration(decl) ||
    decl.initializer === undefined ||
    !ts.isIdentifier(decl.initializer)
  )
    return undefined;
  let fn: ts.Node | undefined = pattern;
  while (fn !== undefined && !isFnWithBody(fn)) fn = fn.parent;
  if (fn === undefined) return undefined;
  const ctor = (first.name as ts.Identifier).text;
  const sup = (second.name as ts.Identifier).text;
  if (ctor === sup || ctor === decl.initializer.text || sup === decl.initializer.text) return undefined;
  const ctorUses = useKinds(fn, ctor, [ctor, sup]);
  const supUses = useKinds(fn, sup, [ctor, sup]);
  if (ctorUses === undefined || supUses === undefined) return undefined;
  const signature = `${ctorUses.join(",")}/${supUses.join(",")}`;
  if (signature === "arg/arg") return "superCall-destructure-direct";
  if (signature === "parent-arg,arg/arg") return "superCall-destructure-parent";
  return undefined;
}

/** A tagged template calls its tag: ``eval`..` ``, ``x.constructor`..` ``, ``setTimeout`..` `` get the same treatment as a call. */
function classifyTag(node: ts.TaggedTemplateExpression, out: Finding[]): void {
  const tag = unparen(node.tag);
  const name = ts.isPropertyAccessExpression(tag) ? tag.name.text : ts.isIdentifier(tag) ? tag.text : null;
  if (name === "setTimeout" || name === "setInterval")
    out.push(finding(`${name} used as a template tag`, "string timer"));
  const folded = ts.isElementAccessExpression(tag) ? constString(tag.argumentExpression) : null;
  if (folded !== null && isBannedValue(folded))
    out.push(finding(`template tag built from "${folded}"`, "template tag"));
}

function classifyCall(node: ts.CallExpression | ts.NewExpression, out: Finding[]): void {
  const callee = unparen(node.expression);
  const memberName = ts.isPropertyAccessExpression(callee)
    ? callee.name.text
    : ts.isElementAccessExpression(callee)
      ? constString(callee.argumentExpression)
      : ts.isIdentifier(callee)
        ? callee.text
        : null;
  const object = ts.isPropertyAccessExpression(callee) ? unparen(callee.expression) : undefined;
  const objectName = object !== undefined && ts.isIdentifier(object) ? object.text : undefined;
  if ((memberName === "setTimeout" || memberName === "setInterval") && node.arguments?.[0] !== undefined) {
    const first = unparen(node.arguments[0]);
    if (constString(first) !== null || ts.isStringLiteralLike(first) || ts.isTemplateExpression(first))
      out.push(finding(`${memberName} with a string argument (eval-like)`, "string timer"));
  }
  if ((memberName === "write" || memberName === "writeln") && objectName === "document")
    out.push(finding("document.write", "document write"));
  if (memberName === "createElement" && objectName === "document") {
    const arg = node.arguments?.[0];
    const v = arg === undefined ? null : constString(arg);
    if (v === null || BAD_ELEMENTS.includes(v.toLowerCase()))
      out.push(finding(`document.createElement(${v === null ? "non-constant" : `"${v}"`})`, "element creation"));
  }
  if (
    memberName === "open" &&
    (ts.isIdentifier(callee) ||
      (objectName !== undefined && ["window", "self", "globalThis", "top", "parent"].includes(objectName)))
  )
    out.push(finding("window.open", "window open"));
}

function classifyAssign(node: ts.BinaryExpression, out: Finding[]): void {
  const left = unparen(node.left);
  const bad =
    (ts.isIdentifier(left) && left.text === "location") ||
    (ts.isPropertyAccessExpression(left) &&
      ((left.name.text === "location" && ts.isIdentifier(left.expression)) ||
        (left.name.text === "href" &&
          ts.isIdentifier(unparen(left.expression)) &&
          ["location"].includes((unparen(left.expression) as ts.Identifier).text)) ||
        (left.name.text === "href" &&
          ts.isPropertyAccessExpression(left.expression) &&
          left.expression.name.text === "location")));
  if (bad) out.push(finding("navigation by assigning to location", "navigation"));
}

/** Parse and classify. Iterative walk: a hostile or deeply nested chunk must not overflow the stack and silently pass. */
export function scanOffscreenBundle(
  src: string,
  version: string = TYPESCRIPT_PIN.version,
  profile: LintProfile = OFFSCREEN_PROFILE,
): Scan {
  const markers = { createLanguageService: false, SyntaxKind: false, versionLiteral: false };
  const sf = ts.createSourceFile("offscreen.js", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const diagnostics = (sf as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics;
  if (!Array.isArray(diagnostics)) return { findings: [], markers, parseProblem: "parse diagnostics are unavailable" };
  if (diagnostics.length > 0)
    return { findings: [], markers, parseProblem: `${diagnostics.length} syntax error(s) while parsing the chunk` };
  const findings: Finding[] = [];
  const stack: ts.Node[] = [sf];
  while (stack.length > 0) {
    const node = stack.pop() as ts.Node;
    classify(node, findings, markers, version, profile);
    ts.forEachChild(node, (c) => {
      stack.push(c);
    });
  }
  return { findings, markers };
}

export type OffscreenAnalysis = { errors: string[]; evidence: string[] };

const identityMatches = (o: CompilerIdentity | undefined): boolean =>
  o !== undefined &&
  o.version === TYPESCRIPT_PIN.version &&
  o.librarySha256 === TYPESCRIPT_PIN.librarySha256 &&
  o.lockIntegrity === TYPESCRIPT_PIN.lockIntegrity &&
  o.consistentPath === true &&
  o.bundledSha256 === TYPESCRIPT_PIN.librarySha256;

/**
 * Honour the exemption candidates of one profile and count them. An id is honoured only when it is in the profile's OWN `expected`
 * set and `honour(id)` holds (that id's trust requirement); every other finding is an error. Counts are exact per id and are checked
 * for an id when `check(id)` holds.
 */
function applyProfileExemptions(
  findings: readonly Finding[],
  profile: LintProfile,
  rules: { honour: (id: string) => boolean; check: (id: string) => boolean },
  errors: string[],
  evidence: string[],
  words: {
    evidence: (id: string, found: number, expected: number) => string;
    error: (id: string, found: number, expected: number) => string;
  },
): void {
  const instances = new Map<string, Set<number>>();
  for (const f of findings) {
    if (
      f.exemption !== undefined &&
      f.instance !== undefined &&
      Object.hasOwn(profile.expected, f.exemption) &&
      rules.honour(f.exemption)
    ) {
      const set = instances.get(f.exemption) ?? new Set<number>();
      set.add(f.instance);
      instances.set(f.exemption, set);
    } else errors.push(`${profile.label}: ${f.detail}`);
  }
  for (const [id, expected] of Object.entries(profile.expected)) {
    if (!rules.check(id)) continue;
    const found = instances.get(id)?.size ?? 0;
    evidence.push(words.evidence(id, found, expected));
    if (found !== expected) errors.push(words.error(id, found, expected));
  }
}

/**
 * What the offscreen lint needs to know about the REST of the build (ADR-0010 decision 5). `pyWorkerVerified`: `pyWorker.js` is in the
 * build and passes its own profile; only then is the one `new Worker("/pyWorker.js")` honoured. `requireWorkerSite`: the chunk must
 * hold exactly one such site (the real build always does, once wired); plain-chunk fixtures leave it off.
 */
export type OffscreenLintContext = { pyWorkerVerified?: boolean; requireWorkerSite?: boolean };

/** Lint one offscreen chunk. `observed` is the identity of the typescript package actually installed (see observeInstalledTypescript). */
export function analyzeOffscreenBundle(
  src: string,
  observed?: CompilerIdentity,
  context: OffscreenLintContext = {},
): OffscreenAnalysis {
  const errors: string[] = [];
  const evidence: string[] = [];
  const scan = scanOffscreenBundle(src);
  if (scan.parseProblem !== undefined)
    return { errors: [`offscreen bundle cannot be verified: ${scan.parseProblem}`], evidence };
  if (/tools\/bench|benchmarks\/(mvp|v2)/.test(src)) errors.push("offscreen bundle references tooling paths");
  const compilerPresent = scan.markers.createLanguageService && scan.markers.SyntaxKind && scan.markers.versionLiteral;
  const trusted = compilerPresent && identityMatches(observed);
  if (compilerPresent && !identityMatches(observed))
    errors.push(
      `offscreen bundle carries the TypeScript compiler ${TYPESCRIPT_PIN.version} but the installed package does not match the pin ` +
        `(version ${observed?.version ?? "unknown"}, sha256 ${observed?.librarySha256 ?? "unknown"}, lock integrity ${observed?.lockIntegrity ?? "unknown"}, ` +
        `consistent path ${observed?.consistentPath ?? "unknown"}, bundled source sha256 ${observed?.bundledSha256 ?? "unbound"}): re-review the lint exemptions`,
    );
  const isWorkerId = (id: string): boolean => id === "offscreen-py-worker-construct";
  if (context.pyWorkerVerified !== true && scan.findings.some((f) => f.exemption === "offscreen-py-worker-construct"))
    errors.push(
      `${OFFSCREEN_PROFILE.label}: new Worker("${PY_WORKER_URL}") is allowed only when ${PY_WORKER_FILE} is in the build and passes its own lint profile`,
    );
  applyProfileExemptions(
    scan.findings,
    OFFSCREEN_PROFILE,
    {
      honour: (id) => (isWorkerId(id) ? context.pyWorkerVerified === true : trusted),
      check: (id) =>
        isWorkerId(id) ? context.pyWorkerVerified === true || context.requireWorkerSite === true : trusted,
    },
    errors,
    evidence,
    {
      evidence: (id, found, expected) =>
        isWorkerId(id)
          ? `exempt identity-bound shape "${id}": ${found} (expected ${expected})`
          : `exempt inert shape "${id}": ${found} (expected ${expected})`,
      error: (id, found, expected) =>
        isWorkerId(id)
          ? `offscreen Worker construction "${id}": found ${found}, expected ${expected} (new Worker("${PY_WORKER_URL}") exactly once)`
          : `typescript exemption "${id}": found ${found}, expected ${expected}: re-review the compiler and these lint exemptions`,
    },
  );
  return { errors, evidence };
}

/**
 * Lint `pyWorker.js` with its own profile (ADR-0010 decision 5): the full ban list, no compiler (any compiler marker is an error), no
 * import/export/import()/import.meta, and exactly one `importScripts` call with the two pinned literals. No trust input is needed:
 * the only honoured id is `pyworker-import-scripts`, exactly once.
 */
export function analyzePyWorkerBundle(src: string): OffscreenAnalysis {
  const errors: string[] = [];
  const evidence: string[] = [];
  const scan = scanOffscreenBundle(src, TYPESCRIPT_PIN.version, PY_WORKER_PROFILE);
  if (scan.parseProblem !== undefined)
    return { errors: [`pyWorker bundle cannot be verified: ${scan.parseProblem}`], evidence };
  if (/tools\/bench|benchmarks\/(mvp|v2)/.test(src)) errors.push("pyWorker bundle references tooling paths");
  for (const [marker, present] of Object.entries(scan.markers))
    if (present)
      errors.push(`pyWorker bundle carries a TypeScript compiler marker (${marker}): no compiler may be bundled`);
  applyProfileExemptions(
    scan.findings,
    PY_WORKER_PROFILE,
    { honour: () => true, check: () => true },
    errors,
    evidence,
    {
      evidence: (id, found, expected) => `exempt shape "${id}": ${found} (expected ${expected})`,
      error: (id, found, expected) => `pyWorker exemption "${id}": found ${found}, expected ${expected}`,
    },
  );
  return { errors, evidence };
}

export const lintPyWorkerBundle = (src: string): string[] => analyzePyWorkerBundle(src).errors;

export const lintOffscreenBundle = (
  src: string,
  observed?: CompilerIdentity,
  context?: OffscreenLintContext,
): string[] => analyzeOffscreenBundle(src, observed, context).errors;

/**
 * The bundle lint exactly as `check-built.ts` wires it: analysis plus the CI evidence lines (chunk size, sha256, exemption counts).
 * `log` receives the evidence; the returned function yields the errors.
 */
export function builtOffscreenLint(
  installed: CompilerIdentity,
  log: (line: string) => void,
  context: OffscreenLintContext = {},
): (src: string) => string[] {
  return (src) => {
    const analysis = analyzeOffscreenBundle(src, installed, context);
    log(`offscreen lint: chunk ${Buffer.byteLength(src)} B, sha256 ${createHash("sha256").update(src).digest("hex")}`);
    for (const l of analysis.evidence) log(`offscreen lint: ${l}`);
    return analysis.errors;
  };
}

/** The pyWorker lint as `check-built.ts` wires it: analysis plus the CI evidence lines (file size, sha256, exemption counts). */
export function builtPyWorkerLint(log: (line: string) => void): (src: string) => string[] {
  return (src) => {
    const analysis = analyzePyWorkerBundle(src);
    log(`pyWorker lint: file ${Buffer.byteLength(src)} B, sha256 ${createHash("sha256").update(src).digest("hex")}`);
    for (const l of analysis.evidence) log(`pyWorker lint: ${l}`);
    return analysis.errors;
  };
}

/** `integrity` of `typescript@<version>` in a pnpm-lock.yaml text, or undefined. */
export function lockIntegrityOf(lockText: string, version: string): string | undefined {
  const m = new RegExp(
    `^  typescript@${version.replaceAll(".", "\\.")}:\\n    resolution: \\{integrity: ([^,}\\s]+)`,
    "m",
  ).exec(lockText);
  return m?.[1];
}

/**
 * Identity of the typescript package the build uses: package.json version, sha256 of lib/typescript.js, the frozen-lockfile tarball
 * integrity, and whether every place that resolves `typescript` (this script, the offscreen entry, the parser actually running)
 * lands on the same real file. `resolveFrom` are file URLs whose `typescript` resolution must all agree.
 */
export function observeInstalledTypescript(
  fromUrl: string,
  resolveFrom: readonly string[] = [],
  lockPath?: string,
): CompilerIdentity {
  const real = (u: string): string => fs.realpathSync(createRequire(u).resolve("typescript"));
  const lib = real(fromUrl);
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", `file://${lib}`), "utf8")) as { version?: string };
  const consistentPath = resolveFrom.every((u) => real(u) === lib) && ts.version === pkg.version;
  const lockText = lockPath !== undefined && fs.existsSync(lockPath) ? fs.readFileSync(lockPath, "utf8") : undefined;
  const lockIntegrity = lockText === undefined ? undefined : lockIntegrityOf(lockText, pkg.version ?? "");
  return {
    version: pkg.version ?? "unknown",
    librarySha256: createHash("sha256")
      .update(new Uint8Array(fs.readFileSync(lib)))
      .digest("hex"),
    ...(lockIntegrity === undefined ? {} : { lockIntegrity }),
    consistentPath,
  };
}
