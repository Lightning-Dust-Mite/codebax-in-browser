// Syntax-aware lint of the offscreen bundle (CIB-28, ADR-0002 addendum). Build-time only: this file is NOT shipped, which is why it may
// import `typescript` (the shipped-source boundary gate scans entrypoints/ and src/, not scripts/).
//
// The chunk is PARSED (the repo's own `typescript` dependency, no new package) and classified by syntax node, so a word inside a string,
// a template or a property name is not mistaken for a call. Prohibited operations are findings; a finding that is provably inert data
// in ONE exact shape of the pinned TypeScript compiler is an exemption candidate. Candidates are honoured only when the installed
// compiler matches the pin (version + sha256 of lib/typescript.js), the chunk carries the compiler's markers, and each shape occurs
// exactly the expected number of times. Everything else fails closed.
//
// LIMITS (see ADR-0002 addendum): this is a static lint of an artifact we produced, not a sandbox and not a proof. Aliasing
// (`const g = globalThis; g[k]`), computed property names, and string building beyond literal concatenation are not detected.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";

/** The one compiler build the exemptions were reviewed against. A different version or file content fails closed. */
export const TYPESCRIPT_PIN = {
  version: "5.9.3",
  librarySha256: "3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675",
} as const;
export type CompilerIdentity = { version: string; librarySha256: string };

export type ExemptionId = "node-core-extras" | "escapedText-eval";
/** Exact number of times each reviewed shape occurs in the minified compiler. A different count means the compiler changed. */
export const EXPECTED_EXEMPTIONS: Readonly<Record<ExemptionId, number>> = {
  "node-core-extras": 1,
  "escapedText-eval": 2,
};
/** The four `node:`-only module names the compiler lists as data (`new Set([...])`), in source order. */
export const NODE_CORE_EXTRAS: readonly string[] = ["node:sea", "node:sqlite", "node:test", "node:test/reporters"];

// A reference to these names anywhere (including as a property name or a string equal to the name) is a finding.
const BANNED_ANYWHERE: readonly string[] = [
  "eval",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "sendBeacon",
  "SharedWorker",
  "WebAssembly",
  "importScripts",
];
// A bare reference or a call/construct through a member is a finding; `x.Function` as an enum-like member name and `Function.prototype` are not.
const BANNED_REFERENCE: readonly string[] = ["Function", "Worker"];

export type Finding = { rule: string; detail: string; exemption?: ExemptionId; instance?: number };
export type Scan = {
  findings: Finding[];
  markers: { createLanguageService: boolean; SyntaxKind: boolean; versionLiteral: boolean };
  parseProblem?: string;
};

const isStringish = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
function isPureAccessChain(n: ts.Expression): boolean {
  let cur = n;
  while (ts.isPropertyAccessExpression(cur)) cur = cur.expression;
  return ts.isIdentifier(cur);
}

/** Value of an expression built only from string literals and `+`, else null. Iterative along the left spine (no stack overflow). */
function foldString(n: ts.Node): string | null {
  const parts: ts.Node[] = [];
  let cur: ts.Node = n;
  while (ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    parts.push(cur.right);
    cur = cur.left;
  }
  parts.push(cur);
  let out = "";
  for (const part of parts.reverse()) {
    const v = isStringish(part) ? part.text : part !== cur && ts.isBinaryExpression(part) ? foldString(part) : null;
    if (v === null) return null;
    out += v;
  }
  return out;
}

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

function isMemberOrKeyName(node: ts.Identifier): boolean {
  const p = node.parent;
  if (!p) return false;
  if (ts.isPropertyAccessExpression(p)) return p.name === node || p.name.text === "prototype";
  return ts.isPropertyAssignment(p) && p.name === node;
}

function bannedReferenceFinding(node: ts.Identifier): Finding | undefined {
  if (!BANNED_REFERENCE.includes(node.text)) return undefined;
  const p = node.parent;
  const calleeOfMember =
    p !== undefined &&
    ts.isPropertyAccessExpression(p) &&
    p.name === node &&
    p.parent !== undefined &&
    (ts.isCallExpression(p.parent) || ts.isNewExpression(p.parent)) &&
    p.parent.expression === p;
  if (isMemberOrKeyName(node) && !calleeOfMember) return undefined;
  return { rule: "reference", detail: `reference to ${node.text}` };
}

function classify(node: ts.Node, out: Finding[], markers: Scan["markers"], version: string): void {
  if (ts.isIdentifier(node)) {
    if (node.text === "createLanguageService") markers.createLanguageService = true;
    if (node.text === "SyntaxKind") markers.SyntaxKind = true;
    if (BANNED_ANYWHERE.includes(node.text)) out.push({ rule: "reference", detail: `reference to ${node.text}` });
    const f = bannedReferenceFinding(node);
    if (f) out.push(f);
    return;
  }
  if (isStringish(node)) {
    const v = node.text;
    if (v === version) markers.versionLiteral = true;
    const bracket = node.parent && ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node;
    if (BANNED_ANYWHERE.includes(v) || (bracket && BANNED_REFERENCE.includes(v))) {
      const instance = v === "eval" ? escapedTextEvalShape(node) : undefined;
      out.push({
        rule: bracket ? "bracket access" : "literal",
        detail: `${bracket ? "bracket access to" : "string literal"} "${v}"`,
        ...(instance === undefined || bracket ? {} : { exemption: "escapedText-eval" as const, instance }),
      });
    }
    if (/^node:[\w/]+$/.test(v)) {
      const instance = nodeCoreExtrasShape(node);
      out.push({
        rule: "node module",
        detail: `node: module name "${v}"`,
        ...(instance === undefined ? {} : { exemption: "node-core-extras" as const, instance }),
      });
    }
    return;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const parentIsPlus =
      node.parent && ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken;
    const v = parentIsPlus ? null : foldString(node);
    if (v !== null && (BANNED_ANYWHERE.includes(v) || BANNED_REFERENCE.includes(v) || /^node:[\w/]+$/.test(v)))
      out.push({ rule: "concatenation", detail: `string concatenation building "${v}"` });
    return;
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const arg = node.arguments[0];
    const ok = node.arguments.length === 1 && arg !== undefined && isStringish(arg) && /^\.{1,2}\//.test(arg.text);
    if (!ok) out.push({ rule: "dynamic import", detail: "import() with a non-literal or non-relative specifier" });
    return;
  }
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    const spec = node.moduleSpecifier;
    if (spec && !(ts.isStringLiteral(spec) && /^\.{1,2}\//.test(spec.text)))
      out.push({ rule: "static import", detail: `import/export from a non-relative specifier ${spec.getText()}` });
    return;
  }
  if (ts.isImportEqualsDeclaration(node)) out.push({ rule: "static import", detail: "import = require()" });
}

/** Parse and classify. Iterative walk: a hostile or deeply nested chunk must not overflow the stack and silently pass. */
export function scanOffscreenBundle(src: string, version: string = TYPESCRIPT_PIN.version): Scan {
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
    classify(node, findings, markers, version);
    ts.forEachChild(node, (c) => {
      stack.push(c);
    });
  }
  return { findings, markers };
}

export type OffscreenAnalysis = { errors: string[]; evidence: string[] };

const identityMatches = (observed: CompilerIdentity | undefined): boolean =>
  observed !== undefined &&
  observed.version === TYPESCRIPT_PIN.version &&
  observed.librarySha256 === TYPESCRIPT_PIN.librarySha256;

/** Lint one offscreen chunk. `observed` is the identity of the typescript package actually installed (see observeInstalledTypescript). */
export function analyzeOffscreenBundle(src: string, observed?: CompilerIdentity): OffscreenAnalysis {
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
        `(version ${observed?.version ?? "unknown"}, sha256 ${observed?.librarySha256 ?? "unknown"}): re-review the lint exemptions`,
    );
  const instances = new Map<ExemptionId, Set<number>>();
  for (const f of scan.findings) {
    if (f.exemption !== undefined && f.instance !== undefined && trusted) {
      const set = instances.get(f.exemption) ?? new Set<number>();
      set.add(f.instance);
      instances.set(f.exemption, set);
    } else errors.push(`offscreen bundle: ${f.detail}`);
  }
  if (trusted)
    for (const id of Object.keys(EXPECTED_EXEMPTIONS) as ExemptionId[]) {
      const found = instances.get(id)?.size ?? 0;
      const expected = EXPECTED_EXEMPTIONS[id];
      evidence.push(`exempt inert shape "${id}": ${found} (expected ${expected})`);
      if (found !== expected)
        errors.push(
          `typescript exemption "${id}": found ${found}, expected ${expected}: re-review the compiler and these lint exemptions`,
        );
    }
  return { errors, evidence };
}

export const lintOffscreenBundle = (src: string, observed?: CompilerIdentity): string[] =>
  analyzeOffscreenBundle(src, observed).errors;

/** Identity of the installed typescript package: its package.json version and the sha256 of its lib/typescript.js. */
export function observeInstalledTypescript(fromUrl: string): CompilerIdentity {
  const lib = createRequire(fromUrl).resolve("typescript");
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", `file://${lib}`), "utf8")) as { version?: string };
  return {
    version: pkg.version ?? "unknown",
    librarySha256: createHash("sha256")
      .update(new Uint8Array(fs.readFileSync(lib)))
      .digest("hex"),
  };
}
