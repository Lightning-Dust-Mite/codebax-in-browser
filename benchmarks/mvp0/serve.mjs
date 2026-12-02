// Tiny static file server for the harnesses: binds 127.0.0.1 only and never serves outside its configured roots.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".html": "text/html", ".txt": "text/plain" };

// routes: { "/prefix/": "/abs/dir" }; files: optional allow-list of relative names per root (undefined = any file under the root);
// Returns a Promise of the listening server (await it before reading srv.address()).
// index: html served at "/" (string) or undefined.
export function staticServer(routes, { index } = {}) {
  const roots = Object.entries(routes).map(([prefix, dir]) => [prefix, path.resolve(dir)]);
  const srv = http.createServer((req, res) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname); } catch { res.writeHead(400); return res.end(); }
    if (pathname === "/" && index !== undefined) { res.writeHead(200, { "content-type": "text/html" }); return res.end(index); }
    for (const [prefix, root] of roots) {
      if (!pathname.startsWith(prefix)) continue;
      const file = path.resolve(root, "." + path.sep + pathname.slice(prefix.length));
      if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
      let st; try { st = fs.statSync(file); } catch { continue; }
      if (!st.isFile()) continue;
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      return fs.createReadStream(file).pipe(res);
    }
    res.writeHead(404); res.end();
  });
  return new Promise((resolve, reject) => { srv.once("error", reject); srv.listen(0, "127.0.0.1", () => resolve(srv)); });
}
