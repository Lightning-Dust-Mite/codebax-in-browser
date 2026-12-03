// Static server for the probe page. Serves only the allowlisted files in this directory.
// `?variant=` selects a Content-Security-Policy header so CSP effects are measured as data.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const FILES = {
  "/probe.html": "text/html; charset=utf-8",
  "/probe-core.js": "text/javascript; charset=utf-8",
  "/probe.js": "text/javascript; charset=utf-8",
  "/ui.js": "text/javascript; charset=utf-8",
};

export const CSP_VARIANTS = {
  default: null,
  // Chrome MV3 default extension_pages policy plus the wasm keyword ADR-0002 relies on.
  "ext-like": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
  // Same without wasm-unsafe-eval: shows what the keyword changes.
  "no-wasm-keyword": "script-src 'self'; object-src 'self'",
  // Cross-origin isolation (COOP/COEP) headers are set below; no CSP.
  isolated: null,
};
const ISOLATION_HEADERS = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
};

export function startServer({ host = "127.0.0.1", port = 0 } = {}) {
  const server = createServer(async (req, res) => {
    try {
      let url;
      try {
        url = new URL(req.url, "http://x");
      } catch {
        res.writeHead(400).end("bad request");
        return;
      }
      const path = url.pathname === "/" ? "/probe.html" : url.pathname;
      const type = FILES[path];
      if (!type) {
        res.writeHead(404).end("not found");
        return;
      }
      const body = await readFile(join(here, path.slice(1)));
      const headers = { "content-type": type, "cache-control": "no-store" };
      const variant = url.searchParams.get("variant") || "default";
      const csp = Object.hasOwn(CSP_VARIANTS, variant) ? CSP_VARIANTS[variant] : null;
      if (csp) headers["content-security-policy"] = csp;
      if (variant === "isolated") Object.assign(headers, ISOLATION_HEADERS);
      res.writeHead(200, headers).end(body);
    } catch {
      res.writeHead(500).end("error");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve({ server, port: server.address().port }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => {
    const i = process.argv.indexOf(`--${n}`);
    return i > 0 ? process.argv[i + 1] : d;
  };
  const host = arg("host", "127.0.0.1");
  const { port } = await startServer({ host, port: Number(arg("port", 8765)) });
  console.log(`probe at http://${host}:${port}/probe.html  (Ctrl-C to stop)`);
}
