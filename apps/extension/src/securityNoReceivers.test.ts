import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// CIB-32 forged-message coverage for the contexts that have NO message receiver: the content script (and the lazy chunk it loads into
// the same isolated world), the options page, and the popup (none exists). A forged message cannot be rejected by a listener that
// does not exist, so the property to prove is that none is ever registered: no runtime.onMessage / onConnect / external variant, no
// window "message" listener and no onmessage handler. Only the service worker (securityForgedSw.test.ts) and the offscreen document
// (runtimeAdapters.test.ts) receive messages, and both check the sender. A syntactic scan: an aliased or computed registration is
// not detected (reviewed by the lint gates).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const RECEIVER_PROPS = new Set([
  "onMessage",
  "onMessageExternal",
  "onConnect",
  "onConnectExternal",
  "onUserScriptMessage",
  "onconnect",
  "onmessage",
  "onmessageerror",
]);
const MESSAGE_EVENTS = new Set(["message", "messageerror", "connect"]);

/** Every message-receiver registration in `text`. */
export function findReceivers(text: string, name = "x.ts"): string[] {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const at = (n: ts.Node, what: string) =>
    found.push(`${what} @${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && RECEIVER_PROPS.has(n.name.text)) at(n, n.name.text);
    if (
      ts.isElementAccessExpression(n) &&
      ts.isStringLiteralLike(n.argumentExpression) &&
      RECEIVER_PROPS.has(n.argumentExpression.text)
    )
      at(n, n.argumentExpression.text);
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      /^(addEventListener|on|once)$/.test(n.expression.name.text)
    ) {
      const first = n.arguments[0];
      if (first !== undefined && ts.isStringLiteralLike(first) && MESSAGE_EVENTS.has(first.text))
        at(n, `listener "${first.text}"`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

function sources(path: string): string[] {
  return existsSync(path) ? [path] : [];
}
function tree(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...tree(p));
    else if (/\.ts$/.test(e.name) && !/\.test\.|\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

// The content script's own source and its imports (intent, routeWatch, githubDom), the lazy chunk, and the options page.
const CONTEXTS: Record<string, string[]> = {
  "content script": [
    ...sources(join(ROOT, "entrypoints/content.ts")),
    ...["intent.ts", "routeWatch.ts", "githubDom.ts", "route.ts"].flatMap((f) => sources(join(ROOT, "src", f))),
  ],
  "lazy chunk (content-script world)": [...sources(join(ROOT, "entrypoints/lazy.ts")), ...tree(join(ROOT, "src/lazy"))],
  "options page": [...tree(join(ROOT, "entrypoints/options")), ...tree(join(ROOT, "src/options"))],
};

describe("the scanner itself (negative controls)", () => {
  it.each([
    ["runtime.onMessage.addListener(() => {})", "onMessage"],
    ["browser.runtime.onMessageExternal.addListener(f)", "onMessageExternal"],
    ["chrome.runtime.onConnect.addListener(f)", "onConnect"],
    ['window.addEventListener("message", f)', 'listener "message"'],
    ['self.addEventListener("message", f)', 'listener "message"'],
    ["worker.onmessage = f", "onmessage"],
    ['port["onMessage"]', "onMessage"],
  ])("finds %s", (code, what) => {
    expect(findReceivers(code).join(",")).toContain(what);
  });
  it("does not flag an outgoing message or an unrelated listener", () => {
    expect(findReceivers('browser.runtime.sendMessage(m); document.addEventListener("click", f)')).toEqual([]);
  });
});

describe("contexts without a message receiver register none, so there is nothing to forge", () => {
  it.each(Object.entries(CONTEXTS))("%s", (_name, files) => {
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(findReceivers(readFileSync(f, "utf8"), relative(ROOT, f))).toEqual([]);
  });

  it("no popup entrypoint exists, so a popup context cannot receive anything", () => {
    expect(readdirSync(join(ROOT, "entrypoints")).filter((n) => /popup|action/i.test(n))).toEqual([]);
  });
});
