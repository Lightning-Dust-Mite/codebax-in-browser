import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildFixtureTarball,
  dripChunks,
  FIXTURE_HOSTS,
  listFiles,
  productProbeManifest,
  sha256,
  writeProductWithProbe,
} from "./productFixture.mjs";
import { judgeProduct, parseProductArgs } from "./productRun.mjs";

const builtManifest = {
  manifest_version: 3,
  background: { scripts: ["background.js"] },
  content_scripts: [{ matches: ["https://github.com/*"], run_at: "document_idle", js: ["content-scripts/content.js"] }],
};

test("the probe manifest only adds one github.com content script and keeps everything else", () => {
  const m = productProbeManifest(builtManifest);
  assert.equal(m.content_scripts.length, 2);
  assert.deepEqual(m.content_scripts[0], builtManifest.content_scripts[0]);
  assert.deepEqual(m.content_scripts[1].matches, ["https://github.com/*"]);
  assert.deepEqual(m.content_scripts[1].js, ["probe.js"]);
  assert.deepEqual(m.background, builtManifest.background);
});

test("negative control: a built manifest of another shape is refused", () => {
  assert.throws(() => productProbeManifest({ ...builtManifest, content_scripts: [] }), /unexpected content_scripts/);
  assert.throws(
    () => productProbeManifest({ ...builtManifest, background: { service_worker: "x.js" } }),
    /no background\.js/,
  );
});

test("the product copy differs from the build in the manifest and probe.js only (same bytes elsewhere)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-pf-"));
  try {
    const built = path.join(tmp, "built");
    fs.mkdirSync(path.join(built, "content-scripts"), { recursive: true });
    fs.writeFileSync(path.join(built, "manifest.json"), JSON.stringify(builtManifest));
    fs.writeFileSync(path.join(built, "background.js"), "bg();");
    fs.writeFileSync(path.join(built, "analyzerWorker.js"), "aw();");
    fs.writeFileSync(path.join(built, "content-scripts", "content.js"), "c();");
    const out = path.join(tmp, "out");
    const r = writeProductWithProbe({ builtDir: built, outDir: out });
    assert.equal(r.backgroundSha256, sha256("bg();"));
    assert.deepEqual(listFiles(out), [...listFiles(built), "probe.js"].sort());
    assert.equal(fs.readFileSync(path.join(out, "background.js"), "utf8"), "bg();");
    assert.throws(() => writeProductWithProbe({ builtDir: built, outDir: out }), /already exists/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("dripChunks covers the buffer exactly, in at most the asked number of chunks", () => {
  const buf = Buffer.from(Array.from({ length: 309 }, (_, i) => i % 256));
  for (const n of [1, 7, 65, 400]) {
    const chunks = dripChunks(buf, n);
    assert.ok(chunks.length <= n || n > buf.length);
    assert.ok(Buffer.concat(chunks).equals(buf));
  }
});

test("the fixture hosts are exactly the three GitHub hosts the product contacts", () => {
  assert.deepEqual(FIXTURE_HOSTS, ["github.com", "api.github.com", "codeload.github.com"]);
});

test("judgeProduct passes only when the job completed in the same event page", () => {
  const good = {
    start: { reply: { ok: true, status: "started" } },
    server: [{ ev: "tarball-served-to-end" }],
    final: { reply: { status: "job", phase: "complete" } },
  };
  assert.equal(judgeProduct(good).pass, true);
  assert.equal(judgeProduct({ ...good, final: { reply: { status: "unknown" } } }).pass, false);
  assert.equal(judgeProduct({ ...good, server: [{ ev: "tarball-closed-early" }] }).pass, false);
  assert.equal(judgeProduct({ ...good, start: { reply: { ok: false, reason: "busy" } } }).pass, false);
});

test("parseProductArgs requires the paths and refuses an unknown flag or a short window", () => {
  const base = ["--firefox", "f", "--geckodriver", "g", "--built", "b", "--scratch", "s", "--out", "o"];
  assert.equal(parseProductArgs(base).dripMs, 65_000);
  assert.equal(parseProductArgs([...base, "--page-control"]).pageControl, true);
  assert.throws(() => parseProductArgs(base.slice(2)), /--firefox is required/);
  assert.throws(() => parseProductArgs([...base, "--nope", "1"]), /unknown argument/);
  assert.throws(() => parseProductArgs([...base, "--drip-ms", "5"]), />= 1000/);
});

test("buildFixtureTarball: fileCount adds synthetic chained modules and refuses a count below 2", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-pf-tar-"));
  try {
    const list = (n, dir) => {
      const tar = buildFixtureTarball(path.join(tmp, dir), n);
      fs.writeFileSync(path.join(tmp, `${dir}.tgz`), tar);
      return execFileSync("tar", ["-tzf", path.join(tmp, `${dir}.tgz`)], { encoding: "utf8" })
        .split("\n")
        .filter((l) => l.endsWith(".ts"));
    };
    assert.equal(list(2, "two").length, 2);
    const five = list(5, "five");
    assert.equal(five.length, 5);
    assert.ok(five.some((l) => l.endsWith("src/gen/m2.ts")));
    assert.throws(() => buildFixtureTarball(path.join(tmp, "bad"), 1), /fileCount/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parseProductArgs: --files, --idle-timeout-ms and --after-ms are validated", () => {
  const base = ["--firefox", "f", "--geckodriver", "g", "--built", "b", "--scratch", "s", "--out", "o"];
  assert.equal(parseProductArgs(base).files, 2);
  const o = parseProductArgs([...base, "--files", "40", "--idle-timeout-ms", "5000", "--after-ms", "0"]);
  assert.deepEqual([o.files, o.idleTimeoutMs, o.afterMs], [40, 5000, 0]);
  assert.throws(() => parseProductArgs([...base, "--files", "1"]), /--files/);
  assert.throws(() => parseProductArgs([...base, "--idle-timeout-ms", "10"]), /--idle-timeout-ms/);
  assert.throws(() => parseProductArgs([...base, "--after-ms", "-1"]), /--after-ms/);
});

test("judgeProduct: synthetic count and recovery checks apply only when requested, and recovery must complete", () => {
  const good = {
    server: [{ ev: "tarball-served-to-end" }],
    start: { reply: { ok: true, status: "started" } },
    final: { reply: { status: "job", phase: "complete", indexed: 40 } },
  };
  assert.equal(judgeProduct({ ...good, files: 40 }).pass, true);
  assert.equal(judgeProduct({ ...good, files: 41 }).pass, false);
  const rec = {
    ...good,
    afterMs: 5000,
    afterIdle: { reply: { status: "unknown" } },
    recoverStart: { reply: { ok: true, status: "started" } },
    recoverFinal: { reply: { status: "job", phase: "complete" } },
  };
  const v = judgeProduct(rec);
  assert.equal(v.pass, true);
  assert.equal(v.afterIdleStatus, "unknown");
  assert.equal(judgeProduct({ ...rec, recoverFinal: { reply: { status: "unknown" } } }).pass, false);
});

test("judgeProduct: a close after every byte was sent is not an early close, a close before it is", () => {
  const base = {
    start: { reply: { ok: true, status: "started" } },
    final: { reply: { status: "job", phase: "complete" } },
  };
  const served = { ev: "tarball-served-to-end" };
  const complete = { ev: "tarball-closed-early", bytesSent: 100, of: 100 };
  assert.equal(judgeProduct({ ...base, server: [served, complete] }).pass, true);
  assert.equal(judgeProduct({ ...base, server: [served, { ...complete, bytesSent: 40 }] }).pass, false);
});
