import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// CIB-32: text taken from a repository (paths, symbol names, source) must only reach the page as text. This scans the extension's own
// shipped sources (comments and string contents are not code, so the AST is used, not a text search) for every DOM API that would turn a
// string into markup, a script handler or a navigation target, so a later change cannot add one unnoticed.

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
    const problems = files.flatMap((f) =>
      findRenderSinks(readFileSync(f, "utf8"), f).map((p) => `${relative(ROOT, f)}: ${p}`),
    );
    expect(problems).toEqual([]);
  });
});
