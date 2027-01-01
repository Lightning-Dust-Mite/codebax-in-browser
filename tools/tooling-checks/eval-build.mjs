// One rerunnable command for the private Chrome EVALUATION build (FOUNDER-20270101-TRIAL-01 item A, CIB-45).
//   node tools/tooling-checks/eval-build.mjs all|build|package|verify [--out DIR] [--allow-dirty] [--py-engine-dir DIR]
//        [--chrome BIN] [--port N (1024-65535)]   Needs Node >= 22.2 (zlib.crc32).
// build   production build with the Cloud origin UNSET (cloud off), incl. check-built; fails loudly otherwise.
// package zip + unpacked copy + eval-manifest.json + INSTALL.md under --out (default ~/.cache/codebax-eval/<shortsha>/).
// verify  real-Chrome local-only proof (isolated throw-away profiles, Chrome for Testing) through the existing golden journeys, with the
//         browser net log as egress evidence; writes <out>/verify/{summary.json,SUMMARY.md}. Exit 0 PASS, 1 FAIL, 2 BLOCKED, 3 NOT_RUN.
// No store publication, no credentials, no personal profile. Heavy steps (build, verify) belong in the resource-admission queue.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const EXT = path.join(REPO, "apps", "extension");
const BUILT = path.join(EXT, ".output", "chrome-mv3");
const STAMP = path.join(EXT, ".output", "eval-build-stamp.json"); // beside the build output, never inside the shipped folder
const E2E = path.join(REPO, "tools", "chrome-e2e", "golden");
const DEFAULT_CHROME = path.join(
  os.homedir(),
  ".cache/puppeteer/chrome/mac_arm-152.0.7977.75/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
);
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

// ---- pure logic ----------------------------------------------------------------------------------------------------------------------

/** Sorted POSIX relative paths of every regular file under dir; a symlink or special file throws (it would escape the tree). */
function filesUnder(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) throw new Error(`${p} is a symlink; refusing to hash or package it`);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out.push(path.relative(dir, p).split(path.sep).join("/"));
      else throw new Error(`${p} is not a regular file`);
    }
  };
  walk(dir);
  return out.sort();
}

/** SHA-256 over "<path>\0<file sha256>\n" lines in sorted path order: independent of mtimes, modes and creation order. */
const hashEntries = (entries) => {
  const h = createHash("sha256");
  for (const [rel, data] of [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    h.update(`${rel}\0${sha256(data)}\n`);
  return h.digest("hex");
};

export const treeSha256 = (dir) =>
  hashEntries(filesUnder(dir).map((rel) => [rel, fs.readFileSync(path.join(dir, rel))]));

/** Deterministic zip (sorted entries, fixed 1980-01-01 timestamp, mode 0644, no extra fields). Byte-stable for one Node/zlib version. */
export function zipDirectory(dir, zipPath) {
  const DOS_DATE = (1 << 5) | 1;
  const local = [];
  const central = [];
  let offset = 0;
  for (const rel of filesUnder(dir)) {
    const data = fs.readFileSync(path.join(dir, rel));
    const body = zlib.deflateRawSync(data, { level: 9 });
    const name = Buffer.from(rel, "utf8");
    const crc = zlib.crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(DOS_DATE, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(name.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE((3 << 8) | 20, 4);
    head.copy(cen, 6, 4, 26); // version needed .. uncompressed size share the local header layout
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    cen.writeUInt32LE(offset, 42);
    local.push(head, name, body);
    central.push(cen, name);
    offset += head.length + name.length + body.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  fs.writeFileSync(zipPath, Buffer.concat([...local, ...central, end]));
}

/** Entries of a zip as Map(path -> bytes), read via the central directory (stored or deflated); a CRC or size mismatch throws. */
export function readZipEntries(zipPath) {
  const z = fs.readFileSync(zipPath);
  let eocd = z.length - 22;
  while (eocd >= 0 && z.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error(`${zipPath}: no end-of-central-directory record`);
  const entries = new Map();
  let p = z.readUInt32LE(eocd + 16);
  for (let i = z.readUInt16LE(eocd + 10); i > 0; i--) {
    if (z.readUInt32LE(p) !== 0x02014b50) throw new Error(`${zipPath}: bad central directory entry`);
    const method = z.readUInt16LE(p + 10);
    const crc = z.readUInt32LE(p + 16);
    const csize = z.readUInt32LE(p + 20);
    const usize = z.readUInt32LE(p + 24);
    const nlen = z.readUInt16LE(p + 28);
    const next = p + 46 + nlen + z.readUInt16LE(p + 30) + z.readUInt16LE(p + 32);
    const name = z.toString("utf8", p + 46, p + 46 + nlen);
    const lho = z.readUInt32LE(p + 42);
    const start = lho + 30 + z.readUInt16LE(lho + 26) + z.readUInt16LE(lho + 28);
    const raw = z.subarray(start, start + csize);
    if (method !== 0 && method !== 8) throw new Error(`${zipPath}: ${name} uses unsupported method ${method}`);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    if (data.length !== usize || zlib.crc32(data) !== crc)
      throw new Error(`${zipPath}: ${name} fails its CRC or size check`);
    entries.set(name, data);
    p = next;
  }
  return entries;
}

/** Re-reads the shipped zip: its entries must hash to the recorded treeSha256 and its bytes to zipSha256. */
export function checkZip(m) {
  try {
    if (hashEntries(readZipEntries(m.zip)) !== m.treeSha256)
      return { status: "FAIL", reason: "the entries of the zip do not hash to the recorded treeSha256" };
    if (sha256(fs.readFileSync(m.zip)) !== m.zipSha256)
      return { status: "FAIL", reason: "the zip bytes do not match the recorded zipSha256" };
    return { status: "PASS" };
  } catch (e) {
    return { status: "FAIL", reason: `the shipped zip cannot be re-read: ${e.message}` };
  }
}

const connectSrcOf = (csp) => {
  const m = /(?:^|;)\s*connect-src\s+([^;]*)/.exec(csp ?? "");
  return m ? m[1].trim().split(/\s+/).sort() : [];
};

export function summarizeManifest(m) {
  const csp = m.content_security_policy?.extension_pages;
  return {
    manifestVersion: m.manifest_version,
    name: m.name,
    version: m.version,
    permissions: [...(m.permissions ?? [])].sort(),
    host_permissions: [...(m.host_permissions ?? [])].sort(),
    optional_host_permissions: [...(m.optional_host_permissions ?? [])].sort(),
    connectSrc: connectSrcOf(csp),
    cloudOrigin: null,
  };
}

const GITHUB_CONNECT = new Set(["https://api.github.com", "https://codeload.github.com"]);

/** The eval build has the Cloud off: no optional host (the Cloud opt-in) and no connect-src origin beyond the two GitHub hosts. */
export function assertCloudOff(summary) {
  if (summary.optional_host_permissions.length > 0)
    throw new Error(`cloud is not off: optional_host_permissions ${JSON.stringify(summary.optional_host_permissions)}`);
  const extra = summary.connectSrc.filter((o) => !GITHUB_CONNECT.has(o) && !/^'[a-z-]+'$/.test(o));
  if (extra.length > 0) throw new Error(`cloud is not off: connect-src lists ${JSON.stringify(extra)}`);
}

/** Dirty = any tracked change or untracked source file; the node_modules links a worktree carries are not source. */
export function dirtyFromPorcelain(text) {
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .some((l) => !/^\?\? (?:.*\/)?node_modules\/?$/.test(l));
}

/**
 * Requests of a Chrome --log-net-log file (URL_REQUEST_START_JOB) as { host, initiator }. A log cut short by a killed browser is repaired
 * by dropping everything after its last "}"; `repaired` says so, because events in the dropped tail are unseen.
 */
export function parseNetlog(text) {
  let log;
  let repaired = false;
  try {
    log = JSON.parse(text);
  } catch {
    repaired = true;
    log = JSON.parse(`${text.slice(0, text.lastIndexOf("}") + 1)}]}`);
  }
  const startJob = log?.constants?.logEventTypes?.URL_REQUEST_START_JOB;
  const requests = [];
  for (const e of log?.events ?? []) {
    if (e.type !== startJob) continue;
    try {
      const u = new URL(String(e.params?.url));
      if (/^(?:https?|wss?):$/.test(u.protocol))
        requests.push({ host: u.hostname, initiator: String(e.params?.initiator ?? "") });
    } catch {}
  }
  return { requests, repaired };
}

export const requestsFromNetlog = (text) => parseNetlog(text).requests;

export const hostsFromNetlog = (text) => [...new Set(requestsFromNetlog(text).map((r) => r.host))].sort();

const EXTENSION_HOSTS = new Set(["api.github.com", "codeload.github.com"]);
const GITHUB_FAMILY = /(?:^|\.)(?:github\.com|githubassets\.com|githubusercontent\.com)$/;
// Chrome's own background traffic seen in a run (sign-in, component and update checks): allowed by name, never by "no initiator".
const BROWSER_INFRA = /(?:^|\.)(?:google\.com|googleapis\.com|gstatic\.com)$/;
/** Human wording of the two name-based allowances above; keep in step with GITHUB_FAMILY and BROWSER_INFRA. */
const EGRESS_ALLOWANCE =
  "Egress allowance is by host name and is broad: browser-infrastructure requests (Chrome's own process) may go to *.google.com, *.googleapis.com and *.gstatic.com; requests the github.com page starts may go to the GitHub family *.github.com, *.githubassets.com and *.githubusercontent.com. Extension-started requests may only go to api.github.com and codeload.github.com.";
const uniq = (a) => [...new Set(a)].sort();

/**
 * Judged by who started the request. Extension-initiated (chrome-extension://) hosts must be the two declared GitHub hosts; requests the
 * github.com page starts may go to GitHub-family hosts; requests with no origin are Chrome's own process (reported, and allowed only to GitHub or the named browser-infrastructure
 * hosts). Any other initiator or host fails, and a violation fails even when no extension request was seen.
 */
export function judgeRequests(reqs) {
  const by = (f) => uniq(reqs.filter(f).map((r) => r.host));
  const fromExt = (r) => r.initiator.startsWith("chrome-extension://");
  const fromPage = (r) => r.initiator === "https://github.com";
  const fromBrowser = (r) => r.initiator === "" || r.initiator === "not an origin";
  const extensionHosts = by(fromExt);
  const pageHosts = by(fromPage);
  const unexpected = uniq([
    ...extensionHosts.filter((h) => !EXTENSION_HOSTS.has(h)),
    ...pageHosts.filter((h) => !GITHUB_FAMILY.test(h)),
    ...reqs
      .filter((r) => !fromExt(r) && !fromPage(r) && !fromBrowser(r))
      .map((r) => `${r.host} (initiator ${r.initiator})`),
    ...by((r) => fromBrowser(r) && !GITHUB_FAMILY.test(r.host) && !BROWSER_INFRA.test(r.host)).map(
      (h) => `${h} (browser process)`,
    ),
  ]);
  const verdict = unexpected.length > 0 ? "FAIL" : extensionHosts.length === 0 ? "NOT_VERIFIED" : "PASS";
  return { verdict, extensionHosts, pageHosts, browserProcessHosts: by(fromBrowser), unexpected };
}

/** The egress part of a verify run, judged from the net logs in netlogDir. */
export function egressPart(netlogDir) {
  const logs = fs.existsSync(netlogDir) ? fs.readdirSync(netlogDir).filter((f) => f.endsWith(".json")) : [];
  if (logs.length === 0) return { status: "NOT_VERIFIED", reason: "the live run wrote no net log" };
  const parsed = logs.map((f) => parseNetlog(fs.readFileSync(path.join(netlogDir, f), "utf8")));
  const reqs = parsed.flatMap((p) => p.requests);
  const repaired = parsed.some((p) => p.repaired);
  const { verdict, ...j } = judgeRequests(reqs);
  // A repaired log lost its tail, so the absence of a violation proves nothing; a violation already seen still fails.
  const status = repaired && verdict !== "FAIL" ? "NOT_VERIFIED" : verdict;
  return { status, repaired, requests: reqs.length, ...j, netlogs: logs.map((f) => path.join(netlogDir, f)) };
}

const RANK = { PASS: 0, NOT_VERIFIED: 1, NOT_RUN: 2, BLOCKED: 3, FAIL: 4 };
export const worst = (statuses) => statuses.reduce((w, s) => (RANK[s] > RANK[w] ? s : w), "PASS");
const EXIT = { PASS: 0, FAIL: 1, BLOCKED: 2, NOT_RUN: 3, NOT_VERIFIED: 3 };

// ---- build / package -----------------------------------------------------------------------------------------------------------------

const git = (...a) => execFileSync("git", ["-C", REPO, ...a], { encoding: "utf8" }).trim();

function revision() {
  return {
    sha: git("rev-parse", "HEAD"),
    branch: git("rev-parse", "--abbrev-ref", "HEAD"),
    dirty: dirtyFromPorcelain(git("status", "--porcelain")),
  };
}

const defaultOut = () => path.join(os.homedir(), ".cache", "codebax-eval", git("rev-parse", "--short", "HEAD"));

export const readStamp = (file) => readJson(file);

/** The 12-hex revision an eval build shows on its options page: the first 12 digits of the git sha it stamps (CIB-45). */
export const shortRevision = (sha) => sha.slice(0, 12);

/** The environment of the production build: Cloud unset, the optional engine inputs set or cleared, and the revision the page will show. */
export function buildEnv(base, { sha, pyEngineDir = null }) {
  const env = { ...base };
  delete env.CBX_CLOUD_API_ORIGIN; // cloud off
  delete env.CODEBAX_REQUIRE_PY_ENGINE;
  if (pyEngineDir) env.CODEBAX_PY_ENGINE_DIR = pyEngineDir;
  else delete env.CODEBAX_PY_ENGINE_DIR;
  env.CBX_BUILD_REVISION = shortRevision(sha);
  return env;
}

/**
 * Judges the options page's build line from the options-journey report of a verify run. The row `build-revision-line` carries one shown
 * revision (or null) per launch; PASS only when every launch shows exactly the revision the manifest records, FAIL on any other value,
 * NOT_VERIFIED when the page showed none or the report has no such row (an older harness).
 */
export function judgeBuildRevisionShown(optionsReport, manifestRevision) {
  const want = shortRevision(String(manifestRevision ?? ""));
  const row = (optionsReport?.rows ?? []).find((r) => r.id === "build-revision-line");
  const shown = row?.detail?.revisions;
  if (!Array.isArray(shown) || shown.length === 0)
    return { status: "NOT_VERIFIED", reason: "the options journey report has no build-revision-line row", want };
  const malformed = Number(row?.detail?.malformed ?? 0);
  if (malformed > 0)
    return { status: "FAIL", reason: `the options page shows ${malformed} malformed Build line(s)`, want, shown };
  if (shown.every((r) => r === null))
    return { status: "NOT_VERIFIED", reason: "the options page showed no Build line", want, shown };
  if (shown.every((r) => r === want)) return { status: "PASS", want, shown };
  return { status: "FAIL", reason: `the options page shows ${JSON.stringify(shown)}, expected ${want}`, want, shown };
}

/** The stamp written by build() must describe the tree that is being packaged now, or the manifest would label a different revision. */
export function assertStampMatches(stamp, rev) {
  if (stamp === null) throw new Error("no build stamp: run build first (package refuses an unstamped build)");
  if (stamp.cloudOriginUnset !== true)
    throw new Error("build stamp does not confirm CBX_CLOUD_API_ORIGIN was unset: rebuild");
  if (stamp.buildRevision !== shortRevision(rev.sha))
    throw new Error(
      `build stamp buildRevision ${stamp.buildRevision} differs from the current revision ${shortRevision(rev.sha)}: rebuild`,
    );
  if (stamp.sha !== rev.sha)
    throw new Error(`build stamp revision ${stamp.sha} differs from the current revision ${rev.sha}: rebuild`);
  if (stamp.dirty !== rev.dirty)
    throw new Error(`build stamp dirty=${stamp.dirty} differs from the current tree dirty=${rev.dirty}: rebuild`);
}

export function build({ pyEngineDir = null } = {}) {
  const rev = revision();
  fs.rmSync(STAMP, { force: true }); // a failed build must leave no stamp behind
  const env = buildEnv(
    { ...process.env, PATH: `${path.join(EXT, "node_modules", ".bin")}${path.delimiter}${process.env.PATH}` },
    { sha: rev.sha, pyEngineDir },
  );
  fs.rmSync(BUILT, { recursive: true, force: true }); // no stale file may ride along
  const script = JSON.parse(fs.readFileSync(path.join(EXT, "package.json"), "utf8")).scripts.build; // wxt build + copy + check-built
  const r = spawnSync("sh", ["-c", script], { cwd: EXT, env, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`extension build failed (exit ${r.status}); no package produced`);
  const summary = summarizeManifest(JSON.parse(fs.readFileSync(path.join(BUILT, "manifest.json"), "utf8")));
  assertCloudOff(summary);
  fs.writeFileSync(
    STAMP,
    `${JSON.stringify({ sha: rev.sha, dirty: rev.dirty, cloudOriginUnset: !("CBX_CLOUD_API_ORIGIN" in env), buildRevision: env.CBX_BUILD_REVISION })}\n`,
  );
  return summary;
}

export function packageBuild({
  out,
  allowDirty = false,
  pyEngine = false,
  built = BUILT,
  stampFile = STAMP,
  rev = revision(),
}) {
  if (rev.dirty && !allowDirty)
    throw new Error(
      "working tree is dirty: commit first, or pass --allow-dirty (the manifest then records dirty:true)",
    );
  const stamp = readStamp(stampFile);
  assertStampMatches(stamp, rev);
  const summary = summarizeManifest(JSON.parse(fs.readFileSync(path.join(built, "manifest.json"), "utf8")));
  assertCloudOff(summary);
  const short = rev.sha.slice(0, 9);
  const unpacked = path.join(out, "unpacked");
  fs.rmSync(unpacked, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  fs.cpSync(built, unpacked, { recursive: true });
  const zip = path.join(out, `codebax-eval-${short}.zip`);
  zipDirectory(unpacked, zip);
  const evalManifest = {
    revision: rev.sha,
    buildRevision: stamp.buildRevision,
    branch: rev.branch,
    dirty: rev.dirty,
    builtAt: new Date().toISOString(),
    zip,
    zipSha256: sha256(fs.readFileSync(zip)),
    unpacked,
    treeSha256: treeSha256(unpacked),
    pyEngine,
    buildStamp: stamp,
    manifest: summary,
    cloudOrigin: null,
  };
  fs.writeFileSync(path.join(out, "eval-manifest.json"), `${JSON.stringify(evalManifest, null, 2)}\n`);
  fs.writeFileSync(path.join(out, "INSTALL.md"), installText(evalManifest));
  return evalManifest;
}

export const installText = (m) => `# CodeBax evaluation build (private, not a store release)

- Revision: \`${m.revision}\` (build line \`${m.buildRevision}\`; branch \`${m.branch}\`${m.dirty ? ", **built from a dirty tree**" : ""})
- Built: ${m.builtAt}
- Zip: \`${m.zip}\` (SHA-256 \`${m.zipSha256}\`)
- Unpacked folder to load: \`${m.unpacked}\` (tree SHA-256 \`${m.treeSha256}\`)
- Network: the Cloud is off in this build. The extension may only talk to ${m.manifest.connectSrc.filter((o) => o.startsWith("https://")).join(", ")}.
- ${EGRESS_ALLOWANCE}

## Install
1. Open \`chrome://extensions\` and switch **Developer mode** on (top right).
2. Click **Load unpacked** and pick the unpacked folder above (to use the zip elsewhere, unzip it first and pick that folder).
3. Open \`chrome://extensions\`, press **Details** on the CodeBax card, then **Extension options**. The last line of that page reads \`Build ${m.buildRevision}\`: it must equal the first 12 characters of \`revision\` in \`eval-manifest.json\` (\`${m.revision}\`). If it differs or is missing, you loaded a different build.
4. Open a file on github.com to try it.

## Remove
1. On \`chrome://extensions\` press **Remove** on the CodeBax card.
2. Delete the unpacked folder and the zip. Removing the extension also deletes the data it stored in the browser.

## What this build does not claim
- It is not published to any store and is not signed or reviewed by one.
- Python support is ${m.pyEngine ? "included but EXPERIMENTAL (accuracy not verified)" : "not included (engine-less build)"}.
- Local-only is evidenced by the verify run in \`verify/\` (observed request hosts, golden journeys); it is not a privacy audit.
`;

// ---- verify --------------------------------------------------------------------------------------------------------------------------

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};

const pngsUnder = (dir) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true })
        .filter((f) => String(f).endsWith(".png"))
        .map((f) => path.join(dir, String(f)))
    : [];

const run = (cmd, args, env = process.env) => {
  const r = spawnSync(cmd, args, { cwd: REPO, env, encoding: "utf8", timeout: 40 * 60_000 });
  return {
    command: [cmd, ...args].join(" "),
    exitCode: r.status,
    output: `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-4000),
  };
};

const statusOfCli = (code) => ({ 0: "PASS", 1: "FAIL", 2: "BLOCKED", 3: "NOT_RUN" })[code] ?? "BLOCKED";

/** Rows of the harness report whose assertion id matches: PASS only if at least one exists and none failed. */
export function assertionRows(report, pattern) {
  const rows = (report?.assertions ?? []).filter((a) => pattern.test(a.id));
  const failed = rows.filter((a) => a.result !== "PASS");
  return {
    status: rows.length === 0 ? "NOT_VERIFIED" : failed.length ? "FAIL" : "PASS",
    matched: rows.length,
    failed: failed.map((a) => a.id),
  };
}

export function verify({ out, chrome = DEFAULT_CHROME, port = null }) {
  const m = readJson(path.join(out, "eval-manifest.json"));
  if (m === null) throw new Error(`no eval-manifest.json in ${out}: run package first`);
  const dir = path.join(out, "verify");
  fs.mkdirSync(dir, { recursive: true });
  const parts = [];
  const add = (id, status, extra = {}) => parts.push({ id, status, ...extra });
  const zipCheck = checkZip(m);
  add("zip-matches-manifest", zipCheck.status, {
    ...(zipCheck.reason ? { reason: zipCheck.reason } : {}),
    note: "the zip re-read from disk, not the unpacked folder the browser journeys load",
  });
  let pythonLive = false;
  const blocked = (why) => add("environment", "BLOCKED", { reason: why });
  if (treeSha256(m.unpacked) !== m.treeSha256)
    blocked("the unpacked folder no longer matches eval-manifest.json treeSha256");
  else if (!fs.existsSync(chrome)) blocked(`no Chrome for Testing at ${chrome}`);
  else {
    const g1 = path.join(dir, "g1-typescript");
    const r1 = run(process.execPath, [
      path.join(E2E, "cli.mjs"),
      "--layer",
      "g1",
      "--lang",
      "typescript",
      "--ext-dir",
      m.unpacked,
      "--chrome",
      chrome,
      "--out",
      g1,
    ]);
    add("g1-typescript-fixture-journeys", statusOfCli(r1.exitCode), {
      ...r1,
      report: path.join(g1, "golden-report.json"),
    });
    const harness =
      readJson(path.join(g1, "harness", "tier-a-on", "report.json")) ??
      readJson(path.join(g1, "harness", "report.json"));
    const ru = run(process.execPath, [path.join(E2E, "altClickUsages.mjs"), "--reuse", path.join(g1, "harness")]);
    add("usages-alt-click", statusOfCli(ru.exitCode), ru);
    const groups = {
      back: /back/,
      "harness-network": /net|egress|idle|host/,
    };
    for (const [k, re] of Object.entries(groups)) {
      const r = assertionRows(harness, re);
      add(`harness-${k}`, r.status, {
        matched: r.matched,
        failed: r.failed,
        note: "rows of the existing hosted harness report, not a separate run",
      });
    }
    const options = readJson(path.join(g1, "harness", "options-journey", "report.json"));
    const optionRows = { assertions: (options?.rows ?? []).map((r) => ({ id: r.id, result: r.result })) };
    for (const [k, re] of Object.entries({ dashboard: /lists|latest|panel/, clear: /clear|restart/ })) {
      const r = assertionRows(optionRows, re);
      add(`options-${k}`, r.status, {
        matched: r.matched,
        failed: r.failed,
        note: "rows of the options-page journey in the harness run",
      });
    }
    const built = judgeBuildRevisionShown(options, m.revision);
    add("options-build-revision", built.status, {
      ...(built.reason ? { reason: built.reason } : {}),
      expected: built.want,
      shown: built.shown,
      note: "the Build line of the options page in the harness options journey, compared with the revision this build stamped",
    });
    if (port === null) {
      add("g2-typescript-live", "NOT_RUN", {
        reason: "no --port given (a live run needs one, not 9333/9339/9340/3333/9350)",
      });
      add("egress", "NOT_RUN", { reason: "the egress capture rides on the live run" });
    } else {
      const g2 = path.join(dir, "g2-typescript");
      const netlogs = path.join(g2, "netlog");
      fs.mkdirSync(netlogs, { recursive: true });
      const r2 = run(
        process.execPath,
        [
          path.join(E2E, "cli.mjs"),
          "--layer",
          "g2",
          "--lang",
          "typescript",
          "--port",
          String(port),
          "--ext-dir",
          m.unpacked,
          "--chrome",
          chrome,
          "--out",
          g2,
        ],
        { ...process.env, CBX_GOLDEN_NETLOG_DIR: netlogs },
      );
      add("g2-typescript-live", statusOfCli(r2.exitCode), {
        ...r2,
        report: path.join(g2, "golden-report.json"),
        note: "the journey runs on a Tier-A-ON copy of this build (one literal patched in background.js)",
      });
      const logs = fs.readdirSync(netlogs).filter((f) => f.endsWith(".json"));
      if (r2.exitCode === 2 || logs.length === 0)
        add("egress", "NOT_VERIFIED", { reason: "the live run was BLOCKED or wrote no net log" });
      else {
        const { status, ...rest } = egressPart(netlogs);
        add("egress", status, {
          ...rest,
          note: "judged by request initiator from Chrome's net log (extension / github.com page / browser process)",
        });
      }
    }
    if (m.pyEngine) {
      const gp = path.join(dir, "g1-python");
      const rp = run(process.execPath, [
        path.join(E2E, "cli.mjs"),
        "--layer",
        "g1",
        "--lang",
        "python",
        "--ext-dir",
        m.unpacked,
        "--chrome",
        chrome,
        "--out",
        gp,
      ]);
      add("g1-python-fixture-journeys", statusOfCli(rp.exitCode), {
        ...rp,
        report: path.join(gp, "golden-report.json"),
      });
    } else
      add("g1-python-fixture-journeys", "NOT_RUN", {
        reason: "engine-less build: no Python engine artifact (CODEBAX_PY_ENGINE_DIR) was supplied",
      });
    if (m.pyEngine && port !== null) {
      // CIB-45: the live Python journey on a real public repository at a pinned commit, with the same initiator-based egress judge
      pythonLive = true;
      const gl = path.join(dir, "g2-python");
      const netlogs = path.join(gl, "netlog");
      fs.mkdirSync(netlogs, { recursive: true });
      const rl = run(
        process.execPath,
        [
          path.join(E2E, "cli.mjs"),
          "--layer",
          "g2",
          "--lang",
          "python",
          "--ext-dir",
          m.unpacked,
          "--chrome",
          chrome,
          "--port",
          String(port),
          "--out",
          gl,
        ],
        { ...process.env, CBX_GOLDEN_NETLOG_DIR: netlogs },
      );
      add("python-live-github", statusOfCli(rl.exitCode), {
        ...rl,
        report: path.join(gl, "golden-report.json"),
        note: "local, real Chrome for Testing, real public code; not hosted CI",
      });
      const logs = fs.readdirSync(netlogs).filter((f) => f.endsWith(".json"));
      if (rl.exitCode === 2 || logs.length === 0)
        add("egress-python", "NOT_VERIFIED", { reason: "the live Python run was BLOCKED or wrote no net log" });
      else {
        const { status, ...rest } = egressPart(netlogs);
        add("egress-python", status, {
          ...rest,
          note: "judged by request initiator from Chrome's net log (extension / github.com page / browser process)",
        });
      }
    }
  }
  if (!pythonLive)
    add("python-live-github", "NOT_RUN", {
      reason:
        "needs a build with the Python engine (--py-engine-dir) and --port: the live Python journey GJ-PY-JOURNEY-001",
    });
  const summary = {
    revision: m.revision,
    zipSha256: m.zipSha256,
    treeSha256: m.treeSha256,
    dirty: m.dirty,
    overall: worst(parts.map((p) => p.status)),
    screenshots: pngsUnder(dir),
    parts,
  };
  fs.writeFileSync(path.join(dir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  const md = [
    `# Eval build verify: ${summary.overall}`,
    "",
    `revision ${m.revision}${m.dirty ? " (dirty)" : ""}`,
    `zip sha256 ${m.zipSha256}`,
    `tree sha256 ${m.treeSha256}`,
    "",
    EGRESS_ALLOWANCE,
    "",
    ...(parts.some((p) => p.id === "python-live-github" && p.status === "NOT_RUN")
      ? ["Overall can be at best NOT_RUN while python-live-github is NOT_RUN, so it is never PASS in this build.", ""]
      : []),
  ];
  for (const p of parts)
    md.push(
      `- **${p.status}** ${p.id}${p.exitCode === undefined ? "" : ` (exit ${p.exitCode}: \`${p.command}\`)`}${p.reason ? ` — ${p.reason}` : ""}${p.hosts ? ` — hosts: ${p.hosts.join(", ")}` : ""}${p.repaired ? " — net log was truncated and repaired; its tail is unseen" : ""}`,
    );
  md.push("", `screenshots: ${summary.screenshots.length}`, ...summary.screenshots.map((s) => `- ${s}`));
  fs.writeFileSync(path.join(dir, "SUMMARY.md"), `${md.join("\n")}\n`);
  return summary;
}

// ---- cli -----------------------------------------------------------------------------------------------------------------------------

/** zlib.crc32 (used by the zip writer and reader) arrived in Node 22.2. */
export function assertNodeVersion(version = process.versions.node) {
  const [major, minor] = version.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 2))
    throw new Error(`Node >= 22.2 is required (zlib.crc32); this is Node ${version}`);
}

export function parseArgs(argv) {
  const a = {
    cmd: argv[0],
    out: null,
    allowDirty: false,
    pyEngineDir: null,
    chrome: DEFAULT_CHROME,
    port: null,
    verify: false,
  };
  for (let i = 1; i < argv.length; i++) {
    const k = argv[i];
    const v = () => {
      if (i + 1 >= argv.length) throw new Error(`${k} needs a value`);
      return argv[++i];
    };
    if (k === "--out") a.out = path.resolve(v());
    else if (k === "--allow-dirty") a.allowDirty = true;
    else if (k === "--py-engine-dir") a.pyEngineDir = path.resolve(v());
    else if (k === "--chrome") a.chrome = v();
    else if (k === "--port") {
      const raw = v();
      a.port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!(a.port >= 1024 && a.port <= 65535))
        throw new Error(`--port must be an integer from 1024 to 65535, got "${raw}"`);
    } else if (k === "--verify") a.verify = true;
    else throw new Error(`unknown argument ${k}`);
  }
  if (!["all", "build", "package", "verify"].includes(a.cmd))
    throw new Error("usage: eval-build.mjs all|build|package|verify [options]");
  return a;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assertNodeVersion();
    const a = parseArgs(process.argv.slice(2));
    const out = a.out ?? defaultOut();
    let code = 0;
    if (a.cmd === "build" || a.cmd === "all") {
      if (!a.allowDirty && revision().dirty)
        throw new Error("working tree is dirty: commit first, or pass --allow-dirty");
      console.log("built; manifest:", JSON.stringify(build({ pyEngineDir: a.pyEngineDir })));
    }
    if (a.cmd === "package" || a.cmd === "all") {
      const m = packageBuild({ out, allowDirty: a.allowDirty, pyEngine: a.pyEngineDir !== null });
      console.log(
        `packaged ${m.zip}\n  zipSha256  ${m.zipSha256}\n  treeSha256 ${m.treeSha256}\n  ${path.join(out, "INSTALL.md")}`,
      );
    }
    if (a.cmd === "verify" || (a.cmd === "all" && a.verify)) {
      const s = verify({ out, chrome: a.chrome, port: a.port });
      console.log(`verify ${s.overall}: ${path.join(out, "verify", "SUMMARY.md")}`);
      code = EXIT[s.overall];
    }
    process.exit(code);
  } catch (e) {
    console.error(`eval-build: ${e.message}`);
    process.exit(2);
  }
}
