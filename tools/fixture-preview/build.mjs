// Builds the FIXTURE PREVIEW into ONE self-contained file: tools/fixture-preview/out/index.html (script inlined, opens from file://).
// usage: node tools/fixture-preview/build.mjs [outFile]
// Uses the vite that WXT already pins (resolved the way tools/chrome-e2e/bundle.mjs does), so no dependency is added. Local only: CI does
// not run it. Never part of the extension bundle or its manifest.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const out = path.resolve(process.argv[2] ?? path.join(here, "out", "index.html"));

const extensionRequire = createRequire(path.join(root, "apps", "extension", "package.json"));
const wxtRequire = createRequire(extensionRequire.resolve("wxt"));
const { build } = await import(wxtRequire.resolve("vite"));

const result = await build({
  root,
  configFile: false,
  logLevel: "warn",
  resolve: { alias: { "@lazy": path.join(root, "apps", "extension", "src", "lazy") } },
  build: {
    write: false,
    minify: false,
    target: "es2022",
    lib: {
      entry: path.join(here, "main.ts"),
      formats: ["iife"],
      name: "cbxFixturePreview",
      fileName: () => "preview.js",
    },
  },
});
const outputs = Array.isArray(result) ? result.flatMap((r) => r.output) : result.output;
const chunk = outputs.find((o) => o.type === "chunk");
if (!chunk) throw new Error("vite produced no chunk");

const template = readFileSync(path.join(here, "template.html"), "utf8");
const script = chunk.code.replaceAll("</script", "<\\/script");
const html = template.replace("/*__PREVIEW_SCRIPT__*/", () => script);
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`built ${path.relative(root, out)} (${html.length} bytes)`);
