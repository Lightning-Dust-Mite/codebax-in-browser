import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// CIB-32: text taken from a repository (paths, symbol names, source) must only reach the page as text. This scans the extension's own
// shipped sources (comments and string contents are not code, so the AST is used, not a text search) for every DOM API that would turn a
// string into markup, a script handler, code or a navigation target, so a later change cannot add one unnoticed.
//
// Detected: markup properties and calls (also as a string-literal or no-substitution-template key, as an object-literal key such as
// `Object.assign(el, {innerHTML})` or a destructuring pattern), DOMParser, eval, `new Function`/`Function(...)`, setTimeout/setInterval
// whose first argument is not a function expression, dangerous setAttribute names, `.href/.src = `, location.assign/replace and
// window.open (the one sanctioned `location.assign` is the sink in src/lazy/sink.ts).
//
// KNOWN LIMITS (a syntactic scan, not data-flow): an aliased or computed non-literal key (`const k = "inner" + "HTML"; el[k] = s`), an
// alias of the global object or of eval (`const e = eval`, `globalThis["ev"+"al"]`), a function value passed to setTimeout that itself
// evals, and a setTimeout whose first argument is an identifier holding a string are NOT detected. Those are reviewed by the lint gate and
// by review, not by this test.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCANNED = ["src", "entrypoints"];

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx|js|mjs)$/.test(e.name) && !/\.test\.|\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

const MARKUP_PROPS = new Set(["innerHTML", "outerHTML", "srcdoc"]);
const MARKUP_CALLS = new Set([
  "insertAdjacentHTML",
  "createContextualFragment",
  "setHTMLUnsafe",
  "parseHTMLUnsafe",
  "write",
  "writeln",
]);
const URL_PROPS = new Set(["href", "src", "action", "formAction"]);
const DANGEROUS_ATTRS = /^(on.+|href|src|srcdoc|action|formaction|xlink:href|style)$/i;

/** Every use in `text` of an API that turns a string into markup, a handler or a URL. */
export function findRenderSinks(text: string, name = "x.ts"): string[] {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const at = (n: ts.Node, what: string) => {
    found.push(`${what} @${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
  };
  const literalKey = (n: ts.Expression): string | null => (ts.isStringLiteralLike(n) ? n.text : null);
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n)) {
      const p = n.name.text;
      if (MARKUP_PROPS.has(p)) at(n, p);
      if (
        URL_PROPS.has(p) &&
        ts.isBinaryExpression(n.parent) &&
        n.parent.left === n &&
        n.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      )
        at(n, `assign .${p}`);
      if (MARKUP_CALLS.has(p) && ts.isCallExpression(n.parent) && n.parent.expression === n) {
        const target = n.expression.getText(sf);
        if (p !== "write" && p !== "writeln") at(n, p);
        else if (/^(document|doc|this\.document)$/.test(target)) at(n, `${target}.${p}`);
      }
    } else if (ts.isElementAccessExpression(n)) {
      const k = literalKey(n.argumentExpression);
      if (k !== null && (MARKUP_PROPS.has(k) || MARKUP_CALLS.has(k))) at(n, `["${k}"]`);
    } else if (ts.isNewExpression(n) && n.expression.getText(sf) === "DOMParser") {
      at(n, "new DOMParser");
    } else if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === "setAttribute"
    ) {
      const a = n.arguments[0];
      if (a === undefined || literalKey(a) === null || DANGEROUS_ATTRS.test(literalKey(a) ?? ""))
        at(n, "setAttribute with a dangerous or non-literal name");
    }
    if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isBindingElement(n)) {
      const key = ts.isBindingElement(n) ? (n.propertyName ?? n.name) : n.name;
      const k = ts.isComputedPropertyName(key)
        ? literalKey(key.expression)
        : ts.isIdentifier(key) || ts.isStringLiteralLike(key)
          ? key.text
          : null;
      if (k !== null && MARKUP_PROPS.has(k)) at(n, `object key ${k}`);
    }
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const callee = n.expression.getText(sf);
      const first = n.arguments?.[0];
      if (callee === "eval") at(n, "eval");
      if (callee === "Function") at(n, "Function constructor");
      if (
        /^(window\.|globalThis\.|self\.)?(setTimeout|setInterval)$/.test(callee) &&
        first !== undefined &&
        !ts.isArrowFunction(first) &&
        !ts.isFunctionExpression(first) &&
        !ts.isIdentifier(first)
      )
        at(n, `${callee} with a non-function first argument`);
      if (/^(window\.|globalThis\.|self\.)?open$/.test(callee)) at(n, "window.open");
      if (/^(window\.|globalThis\.|self\.)?location\.(assign|replace)$/.test(callee)) at(n, callee);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

describe("render sinks (finder self-test)", () => {
  it.each([
    ["innerHTML assignment", "el.innerHTML = s;"],
    ["outerHTML", "el.outerHTML = s;"],
    ["insertAdjacentHTML", 'el.insertAdjacentHTML("beforeend", s);'],
    ["document.write", "document.write(s);"],
    ["bracket innerHTML", 'el["innerHTML"] = s;'],
    ["DOMParser", "new DOMParser().parseFromString(s, 'text/html');"],
    ["createContextualFragment", "range.createContextualFragment(s);"],
    ["setAttribute onclick", 'el.setAttribute("onclick", s);'],
    ["setAttribute href", 'a.setAttribute("href", s);'],
    ["setAttribute computed name", "a.setAttribute(name, s);"],
    ["assign .href", "a.href = s;"],
    ["assign .src", "img.src = s;"],
    ["eval", "eval(s);"],
    ["new Function", "new Function('return ' + s)();"],
    ["Function call", "Function(s)();"],
    ["setTimeout string", 'setTimeout("x()", 0);'],
    ["setInterval template", "window.setInterval(`x()`, 5);"],
    ["setTimeout concatenation", "setTimeout('x(' + s + ')', 0);"],
    ["Object.assign innerHTML", "Object.assign(el, { innerHTML: s });"],
    ["Object.assign outerHTML string key", 'Object.assign(el, { "outerHTML": s });'],
    ["computed literal key", 'Object.assign(el, { ["innerHTML"]: s });'],
    ["shorthand key", "const innerHTML = s; Object.assign(el, { innerHTML });"],
    ["destructuring", "const { innerHTML } = el;"],
    ["renamed destructuring", "const { innerHTML: h } = el;"],
    ["no-substitution template key", "el[`innerHTML`] = s;"],
    ["location.assign", "location.assign(u);"],
    ["location.replace", "window.location.replace(u);"],
    ["window.open", "window.open(u);"],
    ["assign location.href", "location.href = u;"],
  ])("flags %s", (_n, code) => {
    expect(findRenderSinks(code)).not.toEqual([]);
  });

  it("does not flag text-only rendering, or the words in comments and strings", () => {
    const ok = `
      // never innerHTML
      const msg = "innerHTML is not used";
      el.textContent = s;
      el.setAttribute("aria-label", s);
      el.setAttribute("role", "status");
      el.dataset.row = "1";
      stream.write(chunk);
      setTimeout(() => done(), 0);
      setTimeout(fn, 0);
      Object.assign(el, { className: "x", hidden: true });
      const { textContent } = el;
    `;
    expect(findRenderSinks(ok)).toEqual([]);
  });
});

describe("the extension's shipped sources", () => {
  const files = SCANNED.flatMap((d) => sources(join(ROOT, d)));

  it("scans the sources it means to (guards against the scan silently covering nothing)", () => {
    const rel = files.map((f) => relative(ROOT, f));
    expect(rel).toEqual(
      expect.arrayContaining([
        "src/lazy/panelHost.ts",
        "src/lazy/notice.ts",
        "src/options/view.ts",
        "entrypoints/content.ts",
      ]),
    );
    expect(files.length).toBeGreaterThan(50);
  });

  it("contain no API that turns a string into markup, a script handler or a URL", () => {
    const SINK = "src/lazy/sink.ts";
    const all = files.flatMap((f) =>
      findRenderSinks(readFileSync(f, "utf8"), f).map((p) => `${relative(ROOT, f)}: ${p}`),
    );
    // The navigation sink is the one sanctioned `location.assign`: exactly one, in sink.ts. Zero or two is noticed.
    const sanctioned = all.filter((p) => p.startsWith(`${SINK}: location.assign `));
    expect(sanctioned).toHaveLength(1);
    expect(all.filter((p) => !sanctioned.includes(p))).toEqual([]);
  });
});
