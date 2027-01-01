import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertCloudOff,
  assertNodeVersion,
  buildEnv,
  checkZip,
  dirtyFromPorcelain,
  egressPart,
  hostsFromNetlog,
  installText,
  judgeBuildRevisionShown,
  judgeRequests,
  packageBuild,
  parseArgs,
  parseNetlog,
  readStamp,
  readZipEntries,
  requestsFromNetlog,
  shortRevision,
  summarizeManifest,
  treeSha256,
  verify,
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

test("requestsFromNetlog keeps the initiator of each request", () => {
  const log = {
    constants: { logEventTypes: { URL_REQUEST_START_JOB: 7 } },
    events: [
      { type: 7, params: { url: "https://api.github.com/x", initiator: "chrome-extension://abc" } },
      { type: 7 },
    ],
  };
  assert.deepEqual(requestsFromNetlog(JSON.stringify(log)), [
    { host: "api.github.com", initiator: "chrome-extension://abc" },
  ]);
});

const req = (host, initiator) => ({ host, initiator });
const EXT = "chrome-extension://abc";

test("judgeRequests passes declared extension hosts, GitHub page assets and unattributed browser traffic", () => {
  const j = judgeRequests([
    req("api.github.com", EXT),
    req("codeload.github.com", EXT),
    req("github.githubassets.com", "https://github.com"),
    req("www.google.com", "not an origin"),
  ]);
  assert.equal(j.verdict, "PASS");
  assert.deepEqual(j.extensionHosts, ["api.github.com", "codeload.github.com"]);
  assert.deepEqual(j.pageHosts, ["github.githubassets.com"]);
  assert.deepEqual(j.browserProcessHosts, ["www.google.com"]);
});

test("judgeRequests fails an extension request to any other host, a non-GitHub page request, or a foreign initiator", () => {
  assert.deepEqual(judgeRequests([req("cloud.example", EXT)]).unexpected, ["cloud.example"]);
  assert.equal(judgeRequests([req("api.github.com", EXT), req("cloud.example", "https://github.com")]).verdict, "FAIL");
  assert.equal(judgeRequests([req("api.github.com", EXT), req("x.example", "https://evil.example")]).verdict, "FAIL");
});

test("judgeRequests cannot verify without any extension-initiated request", () => {
  assert.equal(judgeRequests([]).verdict, "NOT_VERIFIED");
  assert.equal(judgeRequests([req("github.com", "https://github.com")]).verdict, "NOT_VERIFIED");
});

test("judgeRequests fails a violation even when no extension request was seen", () => {
  assert.equal(judgeRequests([req("cloud.example", "https://github.com")]).verdict, "FAIL");
  assert.equal(judgeRequests([req("cloud.example", "")]).verdict, "FAIL");
});

test("judgeRequests fails an unattributed browser request to a host outside the known browser-infrastructure and GitHub hosts", () => {
  const j = judgeRequests([req("api.github.com", EXT), req("api.cloud.example", "not an origin")]);
  assert.equal(j.verdict, "FAIL");
  assert.deepEqual(j.unexpected, ["api.cloud.example (browser process)"]);
  for (const host of ["accounts.google.com", "update.googleapis.com", "clients2.google.com", "github.com"])
    assert.equal(judgeRequests([req("api.github.com", EXT), req(host, "")]).verdict, "PASS", host);
});

const netlogText = (events, cut = false) => {
  const text = JSON.stringify({ constants: { logEventTypes: { URL_REQUEST_START_JOB: 7 } }, events });
  return cut ? text.replace(/\]\}$/, ",") : text;
};
const startJob = (url, initiator) => ({ type: 7, params: { url, initiator } });
const egressOf = (...texts) => {
  const dir = tmp();
  for (const [i, t] of texts.entries()) fs.writeFileSync(path.join(dir, `n${i}.json`), t);
  return egressPart(dir);
};

test("parseNetlog flags a repaired (truncated) log and not an intact one", () => {
  const events = [startJob("https://api.github.com/x", EXT)];
  assert.equal(parseNetlog(netlogText(events)).repaired, false);
  const cut = parseNetlog(netlogText(events, true));
  assert.equal(cut.repaired, true);
  assert.equal(cut.requests.length, 1);
});

test("egressPart is NOT_VERIFIED, not PASS, when a net log was repaired and no violation was found", () => {
  const events = [startJob("https://api.github.com/x", EXT)];
  assert.equal(egressOf(netlogText(events)).status, "PASS");
  const e = egressOf(netlogText(events, true));
  assert.equal(e.status, "NOT_VERIFIED");
  assert.equal(e.repaired, true);
  assert.equal(egressOf(netlogText(events), netlogText(events, true)).status, "NOT_VERIFIED");
});

test("egressPart keeps FAIL for a violation found in a repaired log", () => {
  const e = egressOf(netlogText([startJob("https://cloud.example/x", EXT)], true));
  assert.equal(e.status, "FAIL");
  assert.equal(e.repaired, true);
});

const SHA = "a".repeat(40);
const fakeBuild = (stamp) => {
  const root = tmp();
  seed(path.join(root, "chrome-mv3"), { "manifest.json": JSON.stringify(MANIFEST), "bg.js": "1" });
  const stampFile = path.join(root, "stamp.json");
  if (stamp !== undefined) fs.writeFileSync(stampFile, JSON.stringify(stamp));
  return { built: path.join(root, "chrome-mv3"), stampFile, out: path.join(root, "out") };
};
const STAMP = { sha: SHA, dirty: false, cloudOriginUnset: true, buildRevision: "a".repeat(12) };
const revOf = (o = {}) => ({ sha: SHA, branch: "b", dirty: false, ...o });

test("readStamp returns null for a missing or unreadable stamp", () => {
  assert.equal(readStamp(path.join(tmp(), "none.json")), null);
});

test("packageBuild refuses a missing build stamp", () => {
  const f = fakeBuild();
  assert.throws(() => packageBuild({ ...f, rev: revOf() }), /stamp/i);
  assert.equal(fs.existsSync(f.out), false);
});

test("packageBuild refuses a stamp whose revision or dirty flag differs from the current tree", () => {
  const f = fakeBuild(STAMP);
  assert.throws(() => packageBuild({ ...f, rev: revOf({ sha: "b".repeat(40) }) }), /stamp.*revision|revision.*stamp/i);
  assert.throws(
    () => packageBuild({ ...f, rev: revOf({ dirty: true }), allowDirty: true }),
    /stamp.*dirty|dirty.*stamp/i,
  );
  assert.equal(fs.existsSync(f.out), false);
});

test("packageBuild refuses a stamp that does not confirm the Cloud origin was unset", () => {
  const f = fakeBuild({ ...STAMP, cloudOriginUnset: false });
  assert.throws(() => packageBuild({ ...f, rev: revOf() }), /cloud/i);
});

test("packageBuild refuses a stamp whose build revision is missing or is not the current revision's first 12 digits", () => {
  const { buildRevision: _omitted, ...legacy } = STAMP;
  assert.throws(() => packageBuild({ ...fakeBuild(legacy), rev: revOf() }), /buildRevision/);
  assert.throws(
    () => packageBuild({ ...fakeBuild({ ...STAMP, buildRevision: "b".repeat(12) }), rev: revOf() }),
    /buildRevision/,
  );
});

test("buildEnv sets CBX_BUILD_REVISION to the first 12 digits of the sha and keeps the Cloud off", () => {
  const sha = "4ca19efb4dcc0123456789abcdef0123456789ab";
  assert.equal(shortRevision(sha), "4ca19efb4dcc");
  const env = buildEnv(
    {
      PATH: "/bin",
      CBX_CLOUD_API_ORIGIN: "https://x.example",
      CBX_BUILD_REVISION: "stale",
      CODEBAX_REQUIRE_PY_ENGINE: "1",
    },
    { sha },
  );
  assert.equal(env.CBX_BUILD_REVISION, "4ca19efb4dcc");
  assert.equal("CBX_CLOUD_API_ORIGIN" in env, false);
  assert.equal("CODEBAX_REQUIRE_PY_ENGINE" in env, false);
  assert.equal(env.PATH, "/bin");
  assert.equal(buildEnv({ CODEBAX_PY_ENGINE_DIR: "/x" }, { sha }).CODEBAX_PY_ENGINE_DIR, undefined);
  assert.equal(buildEnv({}, { sha, pyEngineDir: "/e" }).CODEBAX_PY_ENGINE_DIR, "/e");
});

test("packageBuild records the build revision in eval-manifest.json and INSTALL.md tells the tester where to compare it", () => {
  const f = fakeBuild(STAMP);
  const m = packageBuild({ ...f, rev: revOf() });
  assert.equal(m.buildRevision, "a".repeat(12));
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(f.out, "eval-manifest.json"), "utf8")).buildRevision,
    "a".repeat(12),
  );
  const text = fs.readFileSync(path.join(f.out, "INSTALL.md"), "utf8");
  assert.match(text, /Extension options/);
  assert.ok(text.includes(`Build ${"a".repeat(12)}`));
  assert.match(text, /eval-manifest\.json/);
});

test("judgeBuildRevisionShown passes only the exact revision the manifest records", () => {
  const rev = "4ca19efb4dcc0123456789abcdef0123456789ab";
  const report = (revisions) => ({ rows: [{ id: "build-revision-line", result: "PASS", detail: { revisions } }] });
  assert.equal(judgeBuildRevisionShown(report(["4ca19efb4dcc", "4ca19efb4dcc"]), rev).status, "PASS");
  assert.equal(judgeBuildRevisionShown(report(["4ca19efb4dcc", "aaaaaaaaaaaa"]), rev).status, "FAIL");
  assert.equal(judgeBuildRevisionShown(report(["aaaaaaaaaaaa"]), rev).status, "FAIL");
  assert.equal(judgeBuildRevisionShown(report(["4ca19efb4dcc", null]), rev).status, "FAIL");
});

test("judgeBuildRevisionShown fails a Build line that is present but malformed (uppercase, longer, prefix, wrong word)", () => {
  const rev = "4ca19efb4dcc0123456789abcdef0123456789ab";
  const bad = (malformed) => ({
    rows: [{ id: "build-revision-line", result: "FAIL", detail: { revisions: [null, null], malformed } }],
  });
  assert.equal(judgeBuildRevisionShown(bad(2), rev).status, "FAIL");
  assert.equal(judgeBuildRevisionShown(bad(1), rev).status, "FAIL");
  const clean = {
    rows: [{ id: "build-revision-line", result: "PASS", detail: { revisions: [null, null], malformed: 0 } }],
  };
  assert.equal(judgeBuildRevisionShown(clean, rev).status, "NOT_VERIFIED");
});

test("judgeBuildRevisionShown is NOT_VERIFIED, never PASS, when the page shows no Build line or the report has no row", () => {
  const rev = "4ca19efb4dcc0123456789abcdef0123456789ab";
  const none = { rows: [{ id: "build-revision-line", result: "PASS", detail: { revisions: [null, null] } }] };
  assert.equal(judgeBuildRevisionShown(none, rev).status, "NOT_VERIFIED");
  assert.equal(judgeBuildRevisionShown({ rows: [] }, rev).status, "NOT_VERIFIED");
  assert.equal(judgeBuildRevisionShown(null, rev).status, "NOT_VERIFIED");
  const unjudged = { rows: [{ id: "build-revision-line", result: "FAIL", detail: "never judged" }] };
  assert.equal(judgeBuildRevisionShown(unjudged, rev).status, "NOT_VERIFIED");
});

test("packageBuild with a matching stamp records the stamp values in eval-manifest.json", () => {
  const f = fakeBuild(STAMP);
  const m = packageBuild({ ...f, rev: revOf() });
  assert.deepEqual(m.buildStamp, STAMP);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.out, "eval-manifest.json"), "utf8")).buildStamp, STAMP);
});

const shipped = () => {
  const dir = tmp();
  seed(dir, { "manifest.json": "{}", "a/b.js": "hello hello hello" });
  const out = tmp();
  const zip = path.join(out, "x.zip");
  zipDirectory(dir, zip);
  const m = {
    unpacked: dir,
    treeSha256: treeSha256(dir),
    zip,
    zipSha256: createHash("sha256").update(fs.readFileSync(zip)).digest("hex"),
  };
  return { dir, out, zip, m };
};

test("readZipEntries returns the path and bytes of every entry of a zip this tool wrote", () => {
  const { zip } = shipped();
  const e = readZipEntries(zip);
  assert.deepEqual([...e.keys()], ["a/b.js", "manifest.json"]);
  assert.equal(e.get("a/b.js").toString(), "hello hello hello");
});

test("checkZip passes when the zip re-read matches the recorded tree and zip hashes", () => {
  assert.deepEqual(checkZip(shipped().m), { status: "PASS" });
});

test("checkZip fails a zip whose entries differ from the recorded tree, or whose bytes differ, or that is missing", () => {
  const a = shipped();
  const other = tmp();
  seed(other, { "manifest.json": "{}", "a/b.js": "changed" });
  zipDirectory(other, a.zip);
  assert.equal(
    checkZip({ ...a.m, zipSha256: createHash("sha256").update(fs.readFileSync(a.zip)).digest("hex") }).status,
    "FAIL",
  );
  const b = shipped();
  const bytes = fs.readFileSync(b.zip);
  bytes[12] ^= 1; // a header timestamp: same entries, different zip bytes
  fs.writeFileSync(b.zip, bytes);
  assert.equal(checkZip(b.m).status, "FAIL");
  fs.rmSync(b.zip);
  assert.equal(checkZip(b.m).status, "FAIL");
});

test("verify makes the overall result FAIL when the shipped zip does not match the manifest, even without a browser", () => {
  const a = shipped();
  fs.writeFileSync(path.join(a.out, "eval-manifest.json"), JSON.stringify({ ...a.m, revision: "r", dirty: false }));
  const ok = verify({ out: a.out, chrome: path.join(a.out, "no-chrome") });
  assert.equal(ok.parts.find((p) => p.id === "zip-matches-manifest").status, "PASS");
  assert.notEqual(ok.overall, "FAIL");
  fs.writeFileSync(path.join(a.out, "eval-manifest.json"), JSON.stringify({ ...a.m, zipSha256: "0".repeat(64) }));
  assert.equal(verify({ out: a.out, chrome: path.join(a.out, "no-chrome") }).overall, "FAIL");
});

test("judgeRequests fails host-suffix tricks for page and browser-process initiators", () => {
  const tricks = [
    "evilgithub.com",
    "github.com.evil.example",
    "google.com.evil.example",
    "notgoogle.com",
    "github.com.",
  ];
  for (const host of tricks) {
    assert.equal(
      judgeRequests([req("api.github.com", EXT), req(host, "https://github.com")]).verdict,
      "FAIL",
      `page ${host}`,
    );
    assert.equal(judgeRequests([req("api.github.com", EXT), req(host, "")]).verdict, "FAIL", `browser ${host}`);
  }
});

const ALLOWANCE = [
  "*.google.com",
  "*.googleapis.com",
  "*.gstatic.com",
  "*.github.com",
  "githubassets.com",
  "githubusercontent.com",
];

test("INSTALL.md and SUMMARY.md disclose the breadth of the browser-infrastructure and GitHub-family allowance", () => {
  const install = installText({
    revision: SHA,
    branch: "b",
    dirty: false,
    builtAt: "t",
    zip: "z",
    zipSha256: "s",
    unpacked: "u",
    treeSha256: "t",
    pyEngine: false,
    manifest: summarizeManifest(MANIFEST),
  });
  const a = shipped();
  fs.writeFileSync(path.join(a.out, "eval-manifest.json"), JSON.stringify({ ...a.m, revision: "r", dirty: false }));
  verify({ out: a.out, chrome: path.join(a.out, "no-chrome") });
  const summary = fs.readFileSync(path.join(a.out, "verify", "SUMMARY.md"), "utf8");
  for (const host of ALLOWANCE) {
    assert.ok(install.includes(host), `INSTALL.md lacks ${host}`);
    assert.ok(summary.includes(host), `SUMMARY.md lacks ${host}`);
  }
});

test("SUMMARY.md says overall cannot exceed NOT_RUN while python-live-github is NOT_RUN", () => {
  const a = shipped();
  fs.writeFileSync(path.join(a.out, "eval-manifest.json"), JSON.stringify({ ...a.m, revision: "r", dirty: false }));
  verify({ out: a.out, chrome: path.join(a.out, "no-chrome") });
  const summary = fs.readFileSync(path.join(a.out, "verify", "SUMMARY.md"), "utf8");
  assert.match(summary, /overall can be at best NOT_RUN while python-live-github is NOT_RUN/i);
});

test("python-live-github is NOT_RUN for an engine-less build, naming the engine and port it needs (CIB-45)", () => {
  const a = shipped();
  fs.writeFileSync(path.join(a.out, "eval-manifest.json"), JSON.stringify({ ...a.m, revision: "r", dirty: false }));
  const s = verify({ out: a.out, chrome: path.join(a.out, "no-chrome") });
  const part = s.parts.find((p) => p.id === "python-live-github");
  assert.equal(part.status, "NOT_RUN");
  assert.match(part.reason, /Python engine/);
  assert.match(part.reason, /--port/);
});

test("parseArgs accepts an integer port in 1024-65535 and rejects anything else", () => {
  assert.equal(parseArgs(["verify", "--port", "9360"]).port, 9360);
  assert.equal(parseArgs(["verify", "--port", "1024"]).port, 1024);
  assert.equal(parseArgs(["verify", "--port", "65535"]).port, 65535);
  for (const bad of ["1023", "65536", "abc", "9360.5", "-1", "", "1e4"])
    assert.throws(() => parseArgs(["verify", "--port", bad]), /--port/, bad);
});

test("assertNodeVersion needs Node 22.2 or newer (zlib.crc32)", () => {
  for (const ok of ["22.2.0", "22.12.1", "23.0.0", "24.22.0"]) assertNodeVersion(ok);
  for (const old of ["20.19.0", "22.1.0", "18.0.0"]) assert.throws(() => assertNodeVersion(old), /Node.*22\.2/, old);
});
