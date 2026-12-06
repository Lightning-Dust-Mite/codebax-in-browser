import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// happy-dom replaces the global URL, so paths are built with node:path instead of new URL.
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "github");

export const FIXTURES = [
  "blob-python.html",
  "drift-renamed-classes.html",
  "drift-missing-cursor-area.html",
  "drift-renamed-line-wrapper.html",
  "blob-live-ssr.html",
  "blob-live-hydrated.html",
] as const;
export type FixtureName = (typeof FIXTURES)[number];

export const PLANTED_SHA = "0123456789abcdef0123456789abcdef01234567";

/** Replaces the document body with the fixture's body (happy-dom environment required). */
export function loadFixture(name: FixtureName): Document {
  const html = fs.readFileSync(path.join(dir, name), "utf8");
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "";
  return document;
}

export const readReadme = (): string => fs.readFileSync(path.join(dir, "README.md"), "utf8");

/** First text node under `el` whose text contains `needle`. */
export function textNodeWith(el: ParentNode, needle: string): Text {
  const stack: Node[] = [...Array.from(el.childNodes)];
  while (stack.length > 0) {
    const n = stack.shift() as Node;
    if (n.nodeType === 3 && (n.textContent ?? "").includes(needle)) return n as Text;
    stack.unshift(...Array.from(n.childNodes));
  }
  throw new Error(`fixture has no text node containing ${JSON.stringify(needle)}`);
}
