import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertLoopbackOrigin,
  extensionIdFromSpki,
  HOST_PERMISSION,
  loadOrCreatePublicKey,
  manifestDiff,
  patchManifest,
  probeExpression,
} from "./cloudProbeLocalLib.mjs";

// A fixed public key (SPKI DER, base64) and its id computed independently with: openssl dgst -sha256 | first 32 hex | tr 0-9a-f a-p.
const KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAoRdk03EZnkjqojKUMKYnmMvq4mTsRK+fkPeL7x9vIqOnUJVV+2547z8cKb6JGmCLSCWHbCN2phGb9Dqz19XcTCgwPi9izwworN/+XIMMR3z3wsNrQcgm9EOKANjs9JoRbiM6gjnTMWkGa3R/3JJGk/+wnMjzzYc3zCFtefxdO+jAkMa0JXCU9fKuD35B2N2GrJVxps/Qhr/rUKiegzOq5t0H7zGlMCw2qG2p72p8pys0hM7KKOVD1Kbgx/3kwUagyYnE83nkRoIzzIsyUtOH7jqVifDyE1a9zbf1rb0ysgKK5FxtlgB4fPA16F0xid40xw+Dm/HZ28Yb3TYX4t+gWQIDAQAB";
const KEY_ID = "lcekkgmfmmjgomhgapcfdpgnomfglbkg";
const ORIGIN = "http://127.0.0.1:8787";
const MANIFEST = {
  manifest_version: 3,
  name: "RefWing",
  permissions: ["offscreen"],
  host_permissions: ["https://codeload.github.com/*"],
  content_security_policy: {
    extension_pages:
      "default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com",
  },
  background: { service_worker: "background.js" },
};

test("extension id of a known SPKI", () => {
  assert.equal(extensionIdFromSpki(Buffer.from(KEY, "base64")), KEY_ID);
  assert.match(KEY_ID, /^[a-p]{32}$/);
});

test("mode A changes exactly key and the CSP connect-src, by one token", () => {
  const out = patchManifest(MANIFEST, { origin: ORIGIN, mode: "A", keyB64: KEY });
  assert.deepEqual(Object.keys(manifestDiff(MANIFEST, out)).sort(), ["content_security_policy", "key"]);
  assert.equal(
    out.content_security_policy.extension_pages,
    `default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com ${ORIGIN}`,
  );
  assert.deepEqual(out.host_permissions, MANIFEST.host_permissions);
});

test("mode B additionally appends the loopback host permission, nothing else", () => {
  const out = patchManifest(MANIFEST, { origin: ORIGIN, mode: "B", keyB64: KEY });
  assert.deepEqual(Object.keys(manifestDiff(MANIFEST, out)).sort(), [
    "content_security_policy",
    "host_permissions",
    "key",
  ]);
  assert.deepEqual(out.host_permissions, ["https://codeload.github.com/*", HOST_PERMISSION]);
});

test("the input manifest is not mutated", () => {
  const before = structuredClone(MANIFEST);
  patchManifest(MANIFEST, { origin: ORIGIN, mode: "B", keyB64: KEY });
  assert.deepEqual(MANIFEST, before);
});

test("origins that are not http://127.0.0.1:<digits> are refused", () => {
  for (const bad of [
    "http://127.0.0.1:80 ",
    "http://127.0.0.1:80 https://evil.example",
    "http://127.0.0.1:*",
    "http://127.0.0.1:8787/",
    "http://127.0.0.1",
    "http://*.0.0.1:80",
    "https://127.0.0.1:8787",
    "http://localhost:8787",
    "http://127.0.0.1.evil.example:80",
    "http://127.0.0.1:0",
    "http://127.0.0.1:65536",
    "",
    undefined,
  ])
    assert.throws(
      () => patchManifest(MANIFEST, { origin: bad, mode: "A", keyB64: KEY }),
      /refusing origin/,
      String(bad),
    );
  assert.equal(assertLoopbackOrigin("http://127.0.0.1:65535"), "http://127.0.0.1:65535");
});

test("unknown mode, bad key, or a manifest without exactly one connect-src is refused", () => {
  assert.throws(() => patchManifest(MANIFEST, { origin: ORIGIN, mode: "C", keyB64: KEY }), /mode/);
  assert.throws(() => patchManifest(MANIFEST, { origin: ORIGIN, mode: "A", keyB64: "a b" }), /base64/);
  const none = { ...MANIFEST, content_security_policy: { extension_pages: "default-src 'none'" } };
  assert.throws(() => patchManifest(none, { origin: ORIGIN, mode: "A", keyB64: KEY }), /connect-src/);
  assert.throws(() => patchManifest({}, { origin: ORIGIN, mode: "A", keyB64: KEY }), /content_security_policy/);
});

test("the public key is created once, kept outside the repo state dir given, and yields a stable id", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-probe-test-"));
  try {
    const a = loadOrCreatePublicKey({ stateDir: dir });
    const b = loadOrCreatePublicKey({ stateDir: dir });
    assert.equal(a, b);
    assert.match(extensionIdFromSpki(Buffer.from(a, "base64")), /^[a-p]{32}$/);
    assert.deepEqual(fs.readdirSync(dir), ["public-key.spki.b64"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the service-worker expression is syntactically valid and names both endpoints and the base", () => {
  const src = probeExpression(ORIGIN);
  assert.doesNotThrow(() => new Function(`return ${src}`));
  assert.ok(src.includes("/auth/device/start") && src.includes("/auth/device/session"));
  assert.ok(src.includes(JSON.stringify(ORIGIN)));
});
