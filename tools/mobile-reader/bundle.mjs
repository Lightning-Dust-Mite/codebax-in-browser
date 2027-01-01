// Bundles an entry with the vite that WXT pins (same way as tools/chrome-e2e/bundle.mjs); no dependency added.
// usage: bundle(entry, outFile, { format: "es" | "iife", node: boolean })
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const extRequire = createRequire(path.join(root, "apps", "extension", "package.json"));
const wxtRequire = createRequire(extRequire.resolve("wxt"));

export async function bundle(entry, outFile, { format, node }) {
  const { build } = await import(wxtRequire.resolve("vite"));
  await build({
    root,
    configFile: false,
    logLevel: "warn",
    build: {
      write: true,
      minify: !node,
      outDir: path.dirname(outFile),
      emptyOutDir: false,
      target: "es2022",
      lib: { entry, formats: [format], name: "cbxMobileReader", fileName: () => path.basename(outFile) },
      // The extension pins typescript 5.9.3 (the workspace root carries 7.x, which has no JS compiler API): point at it by path.
      rollupOptions: node
        ? { external: [/^node:/, "typescript"], output: { paths: { typescript: extRequire.resolve("typescript") } } }
        : {},
    },
  });
}
