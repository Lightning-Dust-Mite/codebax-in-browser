// Runs the manifest lint and the size gate against the built extension (.output/<browser>-mv3, `--browser <name>`, default chrome). Executed by `pnpm build`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { evaluateBuilt } from "../src/gates/built-gate.ts";
import { cloudApiOriginFromEnv } from "../src/gates/cloudApiOrigin.ts";
import { expectedContentSecurityPolicyFor } from "../src/gates/extensionPagesCsp.ts";
import {
  buildEntryProblems,
  lintOffscreenDocument,
  offscreenScriptSrcs,
  profileForBrowser,
  TARGET_PROFILES,
  uncoveredScriptFiles,
} from "../src/gates/manifest-lint.ts";
import { optionsBuildProblems } from "../src/gates/options-gate.ts";
import { evaluateOffscreenSize } from "../src/gates/size-gate.ts";
import { LIB_BLOB_MAGIC } from "../src/indexer/ts/libCodec.ts";
import { analyzerHostProblems } from "./analyzerHostLint.ts";
import { listBuildEntries } from "./buildEntries.ts";
import { builtIsolationProblems } from "./bundleIsolation.ts";
import { builtOffscreenLint, observeInstalledTypescript } from "./offscreenAstLint.ts";
import {
  PUT_PHASE_HOOK_DEFINE,
  PUT_PHASE_HOOK_GLOBAL,
  putPhaseHookFlagFromEnv,
  putPhaseHookProblems,
} from "./putPhaseHookFlag.ts";
import { pyBuildProblems, pyWorkerVerified } from "./pyBuildChecks.ts";
import { type EngineLock, verifyPyEngine } from "./pyEngine.ts";
import { PY_FLAG_DEFINE, PY_FLAG_REPORT_FILE, parsePyFlagReport } from "./pyFlag.ts";
import {
  parseServePartialReport,
  SERVE_PARTIAL_DEFINE,
  SERVE_PARTIAL_LITERAL,
  SERVE_PARTIAL_REPORT_FILE,
  servePartialFlagFromEnv,
  servePartialFlagProblems,
} from "./servePartialFlag.ts";
import { browserFromArgs, outputDirFor, reportDirName } from "./targetBrowser.ts";
import { type NoticesLockHolder, noticesProblems } from "./thirdPartyNotices.ts";
import { bindBundledCompiler, REPORT_FILE } from "./typescriptSourceReport.ts";

const browser = browserFromArgs(process.argv.slice(2));
// CIB-152: the gate profile is a function of the browser (chrome and edge: chromium, the unchanged rules; firefox: the additional firefox
// profile). The output directory comes from the browser name, never from the profile.
const profile = profileForBrowser(browser);
const outDir = outputDirFor(browser);
const reportDir = reportDirName(browser);
// The compiler identity is observed from the script, and every place that resolves `typescript` for the offscreen build must land on
// the same real file (the offscreen entry; the parser running here is checked inside), plus the frozen-lockfile tarball integrity.
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// CIB-152 (ADR-0008 section 14): a Worker-host profile (firefox) builds the analyzer into this bundle instead of the offscreen document.
const hostWorker = TARGET_PROFILES[profile].analyzerWorker;
const observedTypescript = observeInstalledTypescript(
  import.meta.url,
  [
    new URL("../entrypoints/offscreen/main.ts", import.meta.url).href,
    ...(hostWorker === null ? [] : [new URL("../entrypoints/analyzerWorker.ts", import.meta.url).href]),
  ],
  path.resolve(pkgRoot, "..", "..", "pnpm-lock.yaml"),
);
// The exemptions are bound to the BYTES the bundler loaded: the sidecar report (scripts/typescriptSourceReport.ts) must show the
// analyzer chunk (the offscreen chunk, or the Worker host bundle of a Worker-host profile) bundled exactly lib/typescript.js with the
// pinned source sha256 and no other compiler-like module.
const offscreenHtmlFile = path.join(outDir, "offscreen.html");
const offscreenChunk = fs.existsSync(offscreenHtmlFile)
  ? offscreenScriptSrcs(fs.readFileSync(offscreenHtmlFile, "utf8"))
      .map((s) => s.replace(/^\//, ""))
      .at(0)
  : hostWorker !== null && fs.existsSync(path.join(outDir, hostWorker))
    ? hostWorker
    : undefined;
const readReport = (): unknown => {
  try {
    return JSON.parse(fs.readFileSync(path.join(pkgRoot, reportDir, REPORT_FILE), "utf8")) as unknown;
  } catch {
    return undefined;
  }
};
const binding =
  offscreenChunk === undefined ? { problems: [] as string[] } : bindBundledCompiler(readReport(), offscreenChunk);
if (binding.sourceSha256 !== undefined)
  console.log(`offscreen lint: bundled typescript source sha256 ${binding.sourceSha256}`);
const installedTypescript = {
  ...observedTypescript,
  ...(binding.sourceSha256 === undefined ? {} : { bundledSha256: binding.sourceSha256 }),
};
const manifest: unknown = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));

// The offscreen chunk constructs the Python worker once (ADR-0010, Option A): that one `new Worker("/pyWorker.js")` is honoured only when
// pyWorker.js is in this build and passes its own lint profile, and the chunk must hold exactly one such site.
const entries = listBuildEntries(outDir);
const allFiles = entries.filter((e) => e.kind === "file").map((e) => e.path);
const pyWorkerOk = pyWorkerVerified(allFiles, (rel) => fs.readFileSync(path.join(outDir, rel), "utf8"));
console.log(
  `offscreen lint: pyWorker.js ${pyWorkerOk ? "verified (in the build, passes its own profile)" : "NOT verified"}`,
);

// The offscreen document is required (permission `offscreen` is granted for it) and its scripts must have no network access.
const offscreenFile = path.join(outDir, "offscreen.html");
// The firefox profile has no offscreen document at all: its presence is an error. Its analyzer runs in the Worker host bundle instead,
// which is judged below by the same offscreen lint profile (the same compiler binding, one literal nested Worker site, size budget).
const offscreenErrors: string[] = !TARGET_PROFILES[profile].offscreenDocument
  ? fs.existsSync(offscreenFile)
    ? [`offscreen.html must not be in a ${profile} build`]
    : []
  : fs.existsSync(offscreenFile)
    ? lintOffscreenDocument(
        fs.readFileSync(offscreenFile, "utf8"),
        (rel) => fs.readFileSync(path.join(outDir, rel), "utf8"),
        builtOffscreenLint(installedTypescript, (l) => console.log(l), {
          pyWorkerVerified: pyWorkerOk,
          requireWorkerSite: true,
        }),
      )
    : ["offscreen.html is missing from the build"];
offscreenErrors.push(...binding.problems);
// CIB-29 E2: the BUILT manifest must carry exactly the extension_pages CSP of src/gates/extensionPagesCsp.ts (lintManifest checks it too,
// through evaluateBuilt; this is the explicit, logged assertion on the file Chrome loads). A static check of the manifest text, not proof of
// what the browser enforces: the hosted chrome-e2e job observes that.
const builtCsp = (manifest as { content_security_policy?: unknown } | null)?.content_security_policy;
console.log(`built manifest CSP: ${JSON.stringify(builtCsp)}`);
// The Cloud API origin is read from the same build-time variable wxt.config.ts reads; an invalid value throws here too.
const cloudOrigin = cloudApiOriginFromEnv(process.env);
const expectedCsp = expectedContentSecurityPolicyFor(cloudOrigin);
if (JSON.stringify(builtCsp) !== JSON.stringify(expectedCsp))
  offscreenErrors.push(`built manifest content_security_policy is not exactly ${JSON.stringify(expectedCsp)}`);
// Every script in the build is covered by a lint (the offscreen chunk is self-contained: any import is an error in the AST lint).
// The options page (ADR-0011) is covered by its own gate below; its scripts are passed here so only a shared or stray file is reported.
const optionsFile = path.join(outDir, "options.html");
const optionsScripts = fs.existsSync(optionsFile) ? offscreenScriptSrcs(fs.readFileSync(optionsFile, "utf8")) : [];
offscreenErrors.push(
  ...buildEntryProblems(entries),
  ...uncoveredScriptFiles(
    manifest,
    fs.existsSync(offscreenFile) ? offscreenScriptSrcs(fs.readFileSync(offscreenFile, "utf8")) : [],
    allFiles,
    optionsScripts,
    profile,
  ),
);
// CIB-26: the Python routing flag the build was compiled with (scripts/pyFlag.ts) is read from the sidecar report; any built script that
// still names the define was not replaced.
const pyFlagReport = ((): unknown => {
  try {
    return JSON.parse(fs.readFileSync(path.join(pkgRoot, reportDir, PY_FLAG_REPORT_FILE), "utf8")) as unknown;
  } catch {
    return undefined;
  }
})();
const pyFlagUnreplaced = allFiles.filter(
  (f) => f.endsWith(".js") && fs.readFileSync(path.join(outDir, f), "utf8").includes(PY_FLAG_DEFINE),
);
// CIB-97: the Tier A partial-serving switch (scripts/servePartialFlag.ts) is judged the same way: the recorded flag must equal the environment
// and no script may still name the define. Its state is printed on every run; ON is a developer-preview build and is never a release build.
const servePartialReport = ((): unknown => {
  try {
    return JSON.parse(fs.readFileSync(path.join(pkgRoot, reportDir, SERVE_PARTIAL_REPORT_FILE), "utf8")) as unknown;
  } catch {
    return undefined;
  }
})();
const servePartial = servePartialFlagProblems(
  {
    enabled: parseServePartialReport(servePartialReport),
    literals: ((): string[] => {
      const bg = path.join(outDir, "background.js");
      return fs.existsSync(bg)
        ? [...fs.readFileSync(bg, "utf8").matchAll(SERVE_PARTIAL_LITERAL)].map((m) => m[1] as string)
        : [];
    })(),
    unreplaced: allFiles.filter(
      (f) => f.endsWith(".js") && fs.readFileSync(path.join(outDir, f), "utf8").includes(SERVE_PARTIAL_DEFINE),
    ),
  },
  servePartialFlagFromEnv(process.env),
);
console.log(`serve partial tier A: ${servePartial.state}`);
offscreenErrors.push(...servePartial.errors);
// CIB-42: the put-phase test hook (scripts/putPhaseHookFlag.ts) must be in a build exactly when CODEBAX_TEST_PUT_PHASE_HOOK=1 requested it;
// a release build carries neither the define nor the hook's global name in any script.
const builtJs = allFiles.filter((f) => f.endsWith(".js"));
const putPhaseHook = putPhaseHookProblems(
  {
    unreplaced: builtJs.filter((f) => fs.readFileSync(path.join(outDir, f), "utf8").includes(PUT_PHASE_HOOK_DEFINE)),
    withGlobal: builtJs.filter((f) => fs.readFileSync(path.join(outDir, f), "utf8").includes(PUT_PHASE_HOOK_GLOBAL)),
  },
  putPhaseHookFlagFromEnv(process.env),
);
console.log(`put-phase test hook: ${putPhaseHook.state}`);
offscreenErrors.push(...putPhaseHook.errors);
// The Python worker (ADR-0010): when pyWorker.js is built it is judged by its own AST lint profile (never the offscreen one), and the
// engine files are reported INCLUDED, NOT_INCLUDED or FAIL. NOT_INCLUDED is printed as such and is never a PASS.
offscreenErrors.push(
  ...pyBuildProblems(
    allFiles,
    (rel) => fs.readFileSync(path.join(outDir, rel), "utf8"),
    (l) => console.log(l),
    {
      // The engine and typeshed bytes in the build are verified against the lock (sha256, size, finding multiset); the lock is only read
      // when an engine is actually present.
      verify: () =>
        verifyPyEngine(
          path.join(outDir, "pyright"),
          JSON.parse(fs.readFileSync(path.join(pkgRoot, "py-engine.lock.json"), "utf8")) as EngineLock,
        ),
      require: process.env["CODEBAX_REQUIRE_PY_ENGINE"] === "1",
      flag: { enabled: parsePyFlagReport(pyFlagReport), unreplaced: pyFlagUnreplaced },
    },
  ),
);
// CIB-77: THIRD-PARTY-NOTICES.txt (Pyright, typeshed, TypeScript and the bundled npm packages) must be in every build with the sha256 and
// size the lock pins, and the committed licence texts it is rendered from must equal their locked hashes (scripts/thirdPartyNotices.ts).
const notices = noticesProblems(
  outDir,
  JSON.parse(fs.readFileSync(path.join(pkgRoot, "py-engine.lock.json"), "utf8")) as NoticesLockHolder,
);
for (const l of notices.lines) console.log(l);
offscreenErrors.push(...notices.problems);
// CIB-40 (ADR-0020): no emitted file may carry tooling code, a Node module import, an unbundled dependency or a source map.
const isolation = builtIsolationProblems(
  allFiles.map((rel) => ({
    path: rel,
    text: /\.(js|mjs|cjs|html|css|json)$/.test(rel) ? fs.readFileSync(path.join(outDir, rel), "utf8") : "",
  })),
  JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as Parameters<
    typeof builtIsolationProblems
  >[1],
);
console.log(`bundle isolation: ${allFiles.length} files scanned, ${isolation.length} problem(s)`);
offscreenErrors.push(...isolation);
// CIB-152 (ADR-0008 section 14): the Worker analyzer host bundle of a Worker-host profile (scripts/analyzerHostLint.ts, unit-tested
// there). Called unconditionally: it returns nothing for a profile without a Worker host.
offscreenErrors.push(
  ...analyzerHostProblems({
    profile,
    readFile: (rel) => {
      const file = path.join(outDir, rel);
      return fs.existsSync(file) ? new Uint8Array(fs.readFileSync(file)) : null;
    },
    installedTypescript,
    pyWorkerVerified: pyWorkerOk,
    log: (l) => console.log(l),
  }),
);
console.log(`target: browser ${browser}, gate profile ${profile}, output ${outDir}`);
for (const e of offscreenErrors) console.error(`manifest lint: ${e}`);
if (offscreenErrors.length === 0)
  console.log(
    TARGET_PROFILES[profile].offscreenDocument
      ? "offscreen lint: ok"
      : `manifest and bundle lint (${profile}): ok (no offscreen document; offscreen lint profile applied to ${hostWorker})`,
  );

// The offscreen bundle carries the TypeScript compiler and the packed lib files (scripts/offscreenLibs.ts). It must contain the packed
// libs (not the empty placeholder) and stay within the offscreen budget (a separate budget: the content-script ones are unchanged).
// Every script the document loads is measured and printed unconditionally, so a CI log carries the number even when a gate fails.
if (fs.existsSync(offscreenFile)) {
  const rels = offscreenScriptSrcs(fs.readFileSync(offscreenFile, "utf8")).map((s) => s.replace(/^\//, ""));
  const present = rels.filter((rel) => fs.existsSync(path.join(outDir, rel)));
  const sizes = present.map((rel) => {
    const bytes = new Uint8Array(fs.readFileSync(path.join(outDir, rel)));
    return { path: rel, raw: bytes.length, gz: zlib.gzipSync(bytes, { level: 9 }).length };
  });
  const packed = present.some((rel) => fs.readFileSync(path.join(outDir, rel)).includes(LIB_BLOB_MAGIC));
  const size = evaluateOffscreenSize(sizes);
  for (const l of size.lines) console.log(`offscreen size: ${l}`);
  const extra = [
    ...size.errors,
    ...(packed ? [] : ["the offscreen bundle does not contain the packed TypeScript lib files"]),
  ];
  for (const e of extra) console.error(`offscreen gate: ${e}`);
  offscreenErrors.push(...extra);
}

// True lazy delivery (ADR-0009): the manifest must list exactly lazy.js as web accessible, the file must exist and be self-contained,
// the bootstrap must load it exactly once without inlining it, and bootstrap and chunk sizes are reported and gated separately.
const gzipOf = (rel: string): number | null => {
  const file = path.join(outDir, rel);
  return fs.existsSync(file) ? zlib.gzipSync(new Uint8Array(fs.readFileSync(file)), { level: 9 }).length : null;
};
const readOf = (rel: string): string | null => {
  const file = path.join(outDir, rel);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
};
// Measured sizes of every built script, printed unconditionally so a CI log carries the evidence even when a gate fails.
const walk = (dir: string): string[] =>
  fs.readdirSync(path.join(outDir, dir), { withFileTypes: true }).flatMap((d) => {
    const rel = path.posix.join(dir, d.name);
    return d.isDirectory() ? walk(rel) : [rel];
  });
for (const rel of walk(".").filter((f) => f.endsWith(".js") || f.endsWith(".html") || f.endsWith(".json")))
  console.log(`built file: ${rel} = ${fs.statSync(path.join(outDir, rel)).size} B raw, ${gzipOf(rel)} B gzip`);
// The options page (ADR-0011, CIB-33): options_ui declared and exact, a static document, one self-contained script, no network or markup
// injection, within its budget. Required: a build without it fails.
const optionsErrors = optionsBuildProblems(manifest, { read: readOf, gzip: gzipOf }, cloudOrigin);
for (const e of optionsErrors) console.error(`options gate: ${e}`);
if (optionsErrors.length === 0) console.log("options gate: ok");
offscreenErrors.push(...optionsErrors);
const built = evaluateBuilt(manifest, { read: readOf, gzip: gzipOf }, profile, cloudOrigin);
for (const l of built.lines) console.log(`size gate: ${l}`);
for (const e of built.errors) console.error(`built gate: ${e}`);
if (built.ok) console.log(`built gate: ok (bootstrap ${built.bootstrapGz} B gzip, lazy chunk ${built.lazyGz} B gzip)`);

process.exitCode = offscreenErrors.length === 0 && built.ok ? 0 : 1;
