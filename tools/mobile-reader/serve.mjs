// Loopback-only static server: node tools/mobile-reader/serve.mjs [dir] [port]   -> http://127.0.0.1:<port>/
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(process.argv[2] ?? path.join(here, "dist"));
const port = Number(process.argv[3] ?? 8765);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json" };

export function serve(root, listenPort) {
  const server = http.createServer((req, res) => {
    const name = new URL(req.url, "http://x").pathname.replace(/^\/+/, "") || "index.html";
    const file = path.join(root, name);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, {
      "content-type": types[path.extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(listenPort, "127.0.0.1", () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await serve(dir, port);
  console.log(`serving ${dir} at http://127.0.0.1:${s.address().port}/`);
}
