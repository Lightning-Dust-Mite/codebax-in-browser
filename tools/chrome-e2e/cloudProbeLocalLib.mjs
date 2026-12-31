// Pure and filesystem helpers of the LOCAL-ONLY Cloud probe (cloudProbeLocal.mjs). Test-only: never imported by run.mjs or any workflow, and
// nothing here touches the repo build: the extension is COPIED to a temp dir and only the copy's manifest.json is patched.
import { createHash, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The only origin shape the patch accepts: http, literal 127.0.0.1, an explicit port. No path, no wildcard, no whitespace. */
const ORIGIN = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/;
export const HOST_PERMISSION = "http://127.0.0.1/*";

/** Returns the origin when it is exactly `http://127.0.0.1:<port>` (port 1-65535, no trailing slash), else throws. */
export function assertLoopbackOrigin(origin) {
  const m = ORIGIN.exec(String(origin));
  const port = m === null ? 0 : Number(m[1]);
  if (m === null || port < 1 || port > 65535)
    throw new Error(`refusing origin ${JSON.stringify(origin)}: only http://127.0.0.1:<port> is accepted`);
  return `http://127.0.0.1:${port}`;
}

/** Extension id of a public key: first 32 hex chars of sha256(DER SPKI), each hex digit 0-9a-f mapped to a-p. */
export function extensionIdFromSpki(spkiDer) {
  const hex = createHash("sha256").update(spkiDer).digest("hex").slice(0, 32);
  return [...hex].map((c) => String.fromCharCode("a".charCodeAt(0) + Number.parseInt(c, 16))).join("");
}

/**
 * The public key (base64 DER SPKI, the manifest `key` format) of the probe. The pair is generated here with node:crypto; only the PUBLIC
 * half is kept (an extension id derives from it alone), in a state dir outside the repo, so the id is stable across runs with no key
 * material committed and no private key anywhere.
 */
export function loadOrCreatePublicKey({ stateDir = path.join(os.homedir(), ".cache", "cbx-cloud-probe") } = {}) {
  const file = path.join(stateDir, "public-key.spki.b64");
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const b64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(file, `${b64}\n`, { mode: 0o644 });
  return b64;
}

/**
 * A patched COPY of a manifest object (the input is not mutated). Always: `key`, and one extra `connect-src` token in
 * content_security_policy.extension_pages. Mode "B" additionally appends `http://127.0.0.1/*` to host_permissions. Mode "A" leaves
 * host_permissions untouched. Nothing else changes.
 */
export function patchManifest(manifest, { origin, mode, keyB64 }) {
  const token = assertLoopbackOrigin(origin);
  if (mode !== "A" && mode !== "B") throw new Error(`mode must be A or B, got ${JSON.stringify(mode)}`);
  if (typeof keyB64 !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(keyB64)) throw new Error("keyB64 is not base64");
  const csp = manifest?.content_security_policy?.extension_pages;
  if (typeof csp !== "string") throw new Error("manifest has no content_security_policy.extension_pages string");
  const directives = csp.split(";").map((d) => d.trim());
  const at = directives.flatMap((d, i) => (/^connect-src(\s|$)/.test(d) ? [i] : []));
  if (at.length !== 1) throw new Error(`expected exactly one connect-src directive, found ${at.length}`);
  directives[at[0]] = `${directives[at[0]]} ${token}`;
  const out = structuredClone(manifest);
  out.key = keyB64;
  out.content_security_policy.extension_pages = directives.join("; ");
  if (mode === "B") out.host_permissions = [...(manifest.host_permissions ?? []), HOST_PERMISSION];
  return out;
}

/** Copies the built extension directory to `dstDir` and rewrites only the copy's manifest.json. Returns the patched manifest. */
export function patchCopy({ srcDir, dstDir, origin, mode, keyB64 }) {
  const srcManifest = path.join(srcDir, "manifest.json");
  const original = JSON.parse(fs.readFileSync(srcManifest, "utf8"));
  const patched = patchManifest(original, { origin, mode, keyB64 });
  fs.cpSync(srcDir, dstDir, { recursive: true });
  fs.writeFileSync(path.join(dstDir, "manifest.json"), `${JSON.stringify(patched)}\n`);
  return { original, patched };
}

/** Key-level diff of two manifests: which top-level keys were added, removed or changed. */
export function manifestDiff(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const diff = {};
  for (const k of keys) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) diff[k] = { before: before[k], after: after[k] };
  }
  return diff;
}

/** Expression run INSIDE the service worker: both probes, in order. Synthetic data only; bodies are reduced to length and JSON keys. */
export function probeExpression(base) {
  return `(async () => {
  const BASE = ${JSON.stringify(base)};
  const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  const read = (res) => ({ "access-control-allow-origin": res.headers.get("access-control-allow-origin"), vary: res.headers.get("vary"), "x-cbx-time": res.headers.get("x-cbx-time") });
  const run = async (label, url, init) => {
    const out = { label, url, threw: false };
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
      out.status = res.status;
      out.headers = read(res);
      const text = await res.text();
      out.bodyLength = text.length;
      try { out.bodyJsonKeys = Object.keys(JSON.parse(text)); } catch { out.bodyJsonKeys = null; }
    } catch (e) {
      out.threw = true;
      out.errorName = e?.name ?? null;
      out.errorMessage = String(e?.message ?? e).slice(0, 200);
      out.blockedByPolicy = e instanceof TypeError;
    }
    return out;
  };
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const publicKey = b64u(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const challenge = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const start = await run("device-start", BASE + "/auth/device/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challenge, clientLabel: "probe", publicKey }),
  });
  start.sent = { challengeLength: challenge.length, publicKeyLength: publicKey.length };
  const session = await run("device-session-preflight", BASE + "/auth/device/session", {
    headers: { authorization: "Bearer cbxs_" + "A".repeat(43) },
  });
  return { origin: self.location.origin, results: [start, session] };
})()`;
}
