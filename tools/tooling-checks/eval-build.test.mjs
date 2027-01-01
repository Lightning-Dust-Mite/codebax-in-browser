import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertCloudOff,
  dirtyFromPorcelain,
  hostsFromNetlog,
  judgeEgress,
  summarizeManifest,
  treeSha256,
  zipDirectory,
} from "./eval-build.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "eval-build-test-"));
const seed = (dir, files) => {
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
};

const MANIFEST = {
  manifest_version: 3,
  name: "CodeBax",
  version: "0.0.0",
  permissions: ["storage", "offscreen"],
  host_permissions: ["https://api.github.com/*", "https://codeload.github.com/*"],
  content_security_policy: {
    extension_pages:
      "default-src 'none'; connect-src https://api.github.com https://codeload.github.com; script-src 'self'",
  },
};

test("summarizeManifest reports permissions, hosts and connect-src, with no cloud origin", () => {
  const s = summarizeManifest(MANIFEST);
  assert.equal(s.version, "0.0.0");
  assert.deepEqual(s.permissions, ["offscreen", "storage"]);
  assert.deepEqual(s.host_permissions, ["https://api.github.com/*", "https://codeload.github.com/*"]);
  assert.deepEqual(s.optional_host_permissions, []);
  assert.deepEqual(s.connectSrc, ["https://api.github.com", "https://codeload.github.com"]);
  assert.equal(s.cloudOrigin, null);
  assertCloudOff(s);
});

test("assertCloudOff refuses a build that declares an optional host or an extra connect-src origin", () => {
  assert.throws(
    () => assertCloudOff(summarizeManifest({ ...MANIFEST, optional_host_permissions: ["https://cloud.example/*"] })),
    /cloud/i,
  );
  const csp = { extension_pages: "connect-src https://api.github.com https://cloud.example" };
  assert.throws(() => assertCloudOff(summarizeManifest({ ...MANIFEST, content_security_policy: csp })), /connect-src/);
});

test("treeSha256 is stable across creation order and changes with content, path or an added file", () => {
  const a = tmp();
  const b = tmp();
  seed(a, { "x.js": "1", "d/y.js": "2" });
  seed(b, { "d/y.js": "2", "x.js": "1" });
  assert.equal(treeSha256(a), treeSha256(b));
  fs.writeFileSync(path.join(b, "x.js"), "3");
  assert.notEqual(treeSha256(a), treeSha256(b));
  fs.writeFileSync(path.join(b, "x.js"), "1");
  fs.renameSync(path.join(b, "x.js"), path.join(b, "z.js"));
  assert.notEqual(treeSha256(a), treeSha256(b));
});

test("treeSha256 refuses a symlink", () => {
  const a = tmp();
  seed(a, { "x.js": "1" });
  fs.symlinkSync(path.join(a, "x.js"), path.join(a, "link.js"));
  assert.throws(() => treeSha256(a), /symlink/);
});

test("zipDirectory is byte-identical for identical content regardless of mtime or creation order", () => {
  const a = tmp();
  const b = tmp();
  seed(a, { "manifest.json": "{}", "a/b.txt": "hello hello hello" });
  seed(b, { "a/b.txt": "hello hello hello", "manifest.json": "{}" });
  fs.utimesSync(path.join(b, "manifest.json"), new Date(2001, 1, 1), new Date(2001, 1, 1));
  const za = path.join(tmp(), "a.zip");
  const zb = path.join(tmp(), "b.zip");
  zipDirectory(a, za);
  zipDirectory(b, zb);
  assert.ok(fs.readFileSync(za).equals(fs.readFileSync(zb)));
  const listing = execFileSync("unzip", ["-Z1", za], { encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(listing, ["a/b.txt", "manifest.json"]);
  assert.equal(execFileSync("unzip", ["-p", za, "a/b.txt"], { encoding: "utf8" }), "hello hello hello");
});

test("dirtyFromPorcelain counts tracked changes and source files but not a node_modules link", () => {
  assert.equal(dirtyFromPorcelain(""), false);
  assert.equal(dirtyFromPorcelain("?? node_modules\n?? apps/extension/node_modules\n"), false);
  assert.equal(dirtyFromPorcelain(" M apps/extension/wxt.config.ts\n"), true);
  assert.equal(dirtyFromPorcelain("?? apps/extension/src/new.ts\n"), true);
});

test("hostsFromNetlog lists request hosts, tolerates a truncated log, and ignores non-network schemes", () => {
  const log = {
    constants: { logEventTypes: { URL_REQUEST_START_JOB: 7 } },
    events: [
      { type: 7, source: { id: 1 }, params: { url: "https://api.github.com/repos/x" } },
      { type: 7, source: { id: 2 }, params: { url: "https://codeload.github.com/x" } },
      { type: 7, source: { id: 3 }, params: { url: "chrome-extension://abc/options.html" } },
      { type: 7, source: { id: 4 }, params: { url: "https://cloud.example/v1" } },
    ],
  };
  const text = JSON.stringify(log);
  const want = ["api.github.com", "cloud.example", "codeload.github.com"];
  assert.deepEqual(hostsFromNetlog(text), want);
  const cut = text.replace(/\]\}$/, ",");
  assert.deepEqual(hostsFromNetlog(cut), want);
});

test("judgeEgress passes GitHub hosts and fails any other host, naming it", () => {
  assert.equal(judgeEgress(["api.github.com", "codeload.github.com", "github.com"]).verdict, "PASS");
  const page = judgeEgress(["github.com", "github.githubassets.com", "avatars.githubusercontent.com"]);
  assert.equal(page.verdict, "PASS");
  assert.deepEqual(page.pageAssetHosts, ["avatars.githubusercontent.com", "github.githubassets.com"]);
  const bad = judgeEgress(["api.github.com", "cloud.example"]);
  assert.equal(bad.verdict, "FAIL");
  assert.deepEqual(bad.unexpected, ["cloud.example"]);
  assert.equal(judgeEgress([]).verdict, "NOT_VERIFIED");
});
