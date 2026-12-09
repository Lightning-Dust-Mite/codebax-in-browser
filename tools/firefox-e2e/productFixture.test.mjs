import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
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
