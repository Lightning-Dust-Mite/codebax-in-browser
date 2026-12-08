// CIB-152: assemble the throwaway harness extension for the real-Firefox Worker host run (tools/firefox-e2e/run.mjs). It takes the
// REAL analyzer host bundles from a Firefox build (`.output/firefox-mv3`: analyzerWorker.js, pyWorker.js and, when the build has one,
// the pyright/ engine) and adds the harness event page and content script of ./extension. The manifest carries the built manifest's
// production `content_security_policy` unchanged (asserted equal to the expected string), no permission, and a 127.0.0.1 fixture
// match instead of github.com. Nothing here is product code.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The production extension-pages CSP (apps/extension/src/gates/extensionPagesCsp.ts); the built manifest must carry exactly this. */
export const PRODUCTION_CSP =
  "default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com";
export const HARNESS_ID = "cib152-ff-harness@codebax.invalid";
/** Files copied from the build: the analyzer host and its nested Python worker are required, the engine is optional. */
export const REQUIRED_BUILT = ["analyzerWorker.js", "pyWorker.js"];
export const OPTIONAL_BUILT = ["pyright/codebaxEngine.js", "pyright/typeshed-stdlib.js"];

/** The harness manifest for a built Firefox manifest; throws when the built CSP is not the production one. */
export function harnessManifest(builtManifest, fixtureOrigin) {
  const csp = builtManifest?.content_security_policy;
  if (JSON.stringify(csp) !== JSON.stringify({ extension_pages: PRODUCTION_CSP }))
    throw new Error(`the built manifest CSP is not the production CSP: ${JSON.stringify(csp)}`);
  // A match pattern has no port (MDN "Match patterns"), so the fixture host is matched on every port.
  const { protocol, hostname } = new URL(fixtureOrigin);
  const match = `${protocol}//${hostname}/*`;
  return {
    manifest_version: 3,
    name: "Codebax CIB-152 Firefox Worker host harness (throwaway)",
    version: "0.0.1",
    description: "Drives the built analyzerWorker.js in a real Firefox. Not product code.",
    permissions: [],
    host_permissions: [match],
    background: { scripts: ["background.js"] },
    content_scripts: [{ matches: [match], js: ["content.js"], run_at: "document_idle" }],
    content_security_policy: csp,
    browser_specific_settings: { gecko: { id: HARNESS_ID, data_collection_permissions: { required: ["none"] } } },
  };
}

/** Write the harness extension into `outDir` (created; must not exist yet). Returns which optional engine files were included. */
export function writeHarnessExtension({ builtDir, outDir, fixtureOrigin }) {
  if (fs.existsSync(outDir)) throw new Error(`${outDir} already exists`);
  const builtManifest = JSON.parse(fs.readFileSync(path.join(builtDir, "manifest.json"), "utf8"));
  const manifest = harnessManifest(builtManifest, fixtureOrigin);
  for (const rel of REQUIRED_BUILT)
    if (!fs.existsSync(path.join(builtDir, rel))) throw new Error(`${rel} is missing from ${builtDir}`);
  fs.mkdirSync(path.join(outDir, "pyright"), { recursive: true });
  const included = [];
  for (const rel of [...REQUIRED_BUILT, ...OPTIONAL_BUILT]) {
    const from = path.join(builtDir, rel);
    if (!fs.existsSync(from)) continue;
    fs.copyFileSync(from, path.join(outDir, rel));
    included.push(rel);
  }
  for (const rel of ["background.js", "content.js"])
    fs.copyFileSync(path.join(here, "extension", rel), path.join(outDir, rel));
  fs.writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return { included, engineIncluded: OPTIONAL_BUILT.every((f) => included.includes(f)) };
}
