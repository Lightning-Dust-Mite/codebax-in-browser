// Bundles swHarness.ts (and the production modules it imports) into one IIFE with the vite that WXT already pins, so no dependency is
// added. usage: node tools/chrome-e2e/bundle.mjs <outFile>
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const out = path.resolve(process.argv[2] ?? "");
if (process.argv[2] === undefined) throw new Error("usage: bundle.mjs <outFile>");

// vite is not a direct dependency of the workspace: resolve it the way WXT does (from wxt's own dependency tree).
const extensionRequire = createRequire(path.join(root, "apps", "extension", "package.json"));
const wxtRequire = createRequire(extensionRequire.resolve("wxt"));
const { build } = await import(wxtRequire.resolve("vite"));

await build({
  root,
  configFile: false,
  logLevel: "warn",
  build: {
    write: true,
    minify: false,
    outDir: path.dirname(out),
    emptyOutDir: false,
    target: "es2022",
    lib: {
      entry: path.join(here, "swHarness.ts"),
      formats: ["iife"],
      name: "cbxSwHarness",
      fileName: () => path.basename(out),
    },
  },
});
console.log(`bundled ${path.relative(root, path.join(here, "swHarness.ts"))} -> ${out}`);
