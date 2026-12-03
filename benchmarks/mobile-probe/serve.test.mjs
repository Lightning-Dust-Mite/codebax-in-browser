import assert from "node:assert/strict";
import { connect } from "node:net";
import { test } from "node:test";
import { startServer } from "./serve.mjs";

const rawRequest = (port, line) =>
  new Promise((resolve, reject) => {
    const s = connect(port, "127.0.0.1", () => s.write(`${line}\r\nHost: x\r\nConnection: close\r\n\r\n`));
    let data = "";
    s.on("data", (d) => {
      data += d;
    });
    s.on("close", () => resolve(data));
    s.on("error", reject);
  });

test("malformed request targets get a response and do not crash the server", async () => {
  const { server, port } = await startServer();
  try {
    for (const target of ["//", "http://", "http://:", "///"]) {
      const out = await rawRequest(port, `GET ${target} HTTP/1.1`);
      assert.match(out, /^HTTP\/1\.1 (200|400|404)/, `target ${target}: ${out.slice(0, 40)}`);
    }
    const ok = await fetch(`http://127.0.0.1:${port}/probe.html`);
    assert.equal(ok.status, 200);
  } finally {
    server.close();
  }
});

test("variants set CSP or isolation headers; unknown variant sets none", async () => {
  const { server, port } = await startServer();
  try {
    const get = (v) => fetch(`http://127.0.0.1:${port}/probe.html?variant=${v}`);
    assert.equal((await get("default")).headers.get("content-security-policy"), null);
    assert.match((await get("ext-like")).headers.get("content-security-policy"), /wasm-unsafe-eval/);
    assert.doesNotMatch((await get("no-wasm-keyword")).headers.get("content-security-policy"), /wasm-unsafe-eval/);
    const iso = await get("isolated");
    assert.equal(iso.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(iso.headers.get("cross-origin-embedder-policy"), "require-corp");
    assert.equal((await get("constructor")).headers.get("content-security-policy"), null);
  } finally {
    server.close();
  }
});
