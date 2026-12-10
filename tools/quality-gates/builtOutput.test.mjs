import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildTimeNeedles, checkText, LIMITS, scanBuiltOutput } from "./builtOutput.mjs";

// Each test names the one-line mutation of builtOutput.mjs that turns it red, derived by hand (not by running a mutation tool).

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REAL = JSON.parse(readFileSync(path.join(HERE, "licence-allowlist.json"), "utf8"));
const ALLOW = {
  licences: [
    { id: "MIT", rationale: "r" },
    { id: "Apache-2.0", rationale: "r" },
  ],
  packages: [
    { name: "lightningcss", version: "1.33.0", licence: "MPL-2.0", scope: "build-time-only" },
    { name: "lightningcss-linux-x64-gnu", version: "1.33.0", licence: "MPL-2.0", scope: "build-time-only" },
    { name: "other-pkg", version: "1.0.0", licence: "BSD-3-Clause", scope: "runtime" },
  ],
};

/** Creates a temp dir holding `files` (relative path -> text), runs scanBuiltOutput on it, always cleans up. */
function scan(files, allow = ALLOW, limits = LIMITS, extra = () => {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "built-output-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      const f = path.join(dir, rel);
      mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, text);
    }
    extra(dir);
    return scanBuiltOutput(dir, allow, limits);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const CLEAN = {
  "background.js": "console.log(1);",
  "chunks/a.css": "a{color:red}",
  "manifest.json": '{"name":"x"}',
  "icon.png": "lightningcss",
};

test("a clean fixture passes; only text extensions are scanned (the .png mentioning lightningcss is ignored)", () => {
  // Mutation: drop the NEEDLE_EXTENSIONS skip (`continue`) -> the .png is scanned and `problems` is non-empty, and scanned becomes 4.
  const r = scan(CLEAN);
  assert.deepEqual(r.problems, []);
  assert.equal(r.scanned, 3);
});

test("a build-time-only package name in emitted JS fails, naming file and package", () => {
  // Mutation: make buildTimeNeedles return [] (or never push the problem) -> red.
  const r = scan({ ...CLEAN, "chunks/b.js": "require('lightningcss')" });
  assert.deepEqual(r.problems, ['chunks/b.js: build-time-only package "lightningcss" appears in the built output']);
});

test("a platform package is reported by its own (longest) name; the match is case-insensitive; also in JSON", () => {
  // Mutation: drop the longest-first sort -> reported as "lightningcss" (red); drop toLowerCase on `lower` -> red.
  const r = scan({ ...CLEAN, "x.json": '{"d":"LightningCSS-Linux-X64-GNU"}' });
  assert.deepEqual(r.problems, [
    'x.json: build-time-only package "lightningcss-linux-x64-gnu" appears in the built output',
    'x.json: build-time-only package "lightningcss" appears in the built output',
  ]);
});

test("needles are exactly the build-time-only package names of the allowlist (real allowlist: 13)", () => {
  // Mutation: remove the scope filter -> "other-pkg" becomes a needle (red); real list count changes if any entry is dropped.
  assert.deepEqual(buildTimeNeedles(ALLOW), ["lightningcss-linux-x64-gnu", "lightningcss"]);
  const real = buildTimeNeedles(REAL);
  assert.equal(real.length, 13);
  assert.ok(real.every((n) => n.startsWith("lightningcss") || n === "axe-core"));
  assert.ok(real.includes("axe-core"));
  assert.deepEqual(buildTimeNeedles({}), []);
});

test("SPDX markers: an allowlisted licence passes; MPL-2.0, an unknown licence and an empty id fail", () => {
  // Mutation: skip the SPDX loop -> the three failing cases go green (red tests); replace evaluateExpression with `ok: true` -> GPL case red.
  const f = (t) => checkText("a.js", t, ".js", ALLOW);
  assert.deepEqual(f("// SPDX-License-Identifier: MIT\n"), []);
  assert.deepEqual(f("/* SPDX-License-Identifier: Apache-2.0 */"), []);
  assert.deepEqual(f("// SPDX-License-Identifier: MPL-2.0\n"), ['a.js: unexpected SPDX marker "MPL-2.0"']);
  assert.deepEqual(f("// SPDX-License-Identifier: GPL-3.0-only\n"), ['a.js: unexpected SPDX marker "GPL-3.0-only"']);
  assert.deepEqual(f("// SPDX-License-Identifier:\n"), ['a.js: unexpected SPDX marker ""']);
  assert.deepEqual(f("// spdx-license-identifier: MIT AND MPL-2.0\n"), [
    'a.js: unexpected SPDX marker "MIT AND MPL-2.0"',
  ]);
});

test("@license markers: allowlisted passes (also on the next comment line); none, unknown or MPL-2.0 fails", () => {
  // Mutation: make `badExpression` return false -> the no-id/unknown cases go green (red). `MIT, MPL-2.0` fails because it does not parse and MPL-2.0 is not an allowlisted id.
  const f = (t) => checkText("a.js", t, ".js", ALLOW);
  assert.deepEqual(f("/** @license MIT */"), []);
  assert.deepEqual(f("/**\n * @license\n * Apache-2.0\n */ var a;"), []);
  assert.equal(f("/** @license */").length, 1);
  assert.equal(f("/** @license Proprietary */").length, 1);
  assert.equal(f("/** @license MIT, MPL-2.0 */").length, 1);
  assert.equal(f("/* @LICENSE GPL-3.0 */").length, 1);
});

test("a marker with no closing and a long body is still found (window, not a regex that may miss)", () => {
  // Mutation: replace the window scan with a regex requiring `*/` within 300 chars -> this unterminated marker is missed (red).
  // Allowlisted ids only: the result must come from the window rule, not from an unknown id.
  const long = `/** @license ${"MIT AND ".repeat(80)}MIT */`;
  assert.match(checkText("a.js", long, ".js", ALLOW)[0], /@license expression not terminated within 300 chars/);
});

test("markers are only checked in JS/CSS; .html and .json are not marker-scanned", () => {
  // Mutation: drop the MARKER_EXTENSIONS early return -> this .json marker is reported (red).
  assert.deepEqual(checkText("a.json", '{"t":"@license GPL"}', ".json", ALLOW), []);
  assert.equal(checkText("a.css", "/*! @license GPL */", ".css", ALLOW).length, 1);
});

test("fail closed: missing directory, a file path, and an output without any JS/CSS", () => {
  // Mutation: remove the `sawCode` problem -> the empty case is green (red); make lstat failure return no problem -> missing case red.
  assert.equal(scanBuiltOutput(path.join(tmpdir(), "built-output-does-not-exist-xyz"), ALLOW).problems.length, 1);
  const dir = mkdtempSync(path.join(tmpdir(), "built-output-"));
  try {
    writeFileSync(path.join(dir, "f.js"), "1");
    assert.match(scanBuiltOutput(path.join(dir, "f.js"), ALLOW).problems[0], /not a directory/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(scan({ "manifest.json": "{}" }).problems, [
    "no JS or CSS file found in the built output (empty or wrong directory)",
  ]);
});

test("caps: per-file size, total size, entry count and depth each fail", () => {
  // Mutation: change the matching `>` comparison (size / total / entries / depth) to `>=`+1 or remove it -> that case red.
  const tiny = { ...LIMITS, maxFileBytes: 10 };
  assert.match(scan({ "a.js": "x".repeat(11) }, ALLOW, tiny).problems[0], /exceeds the 10 byte per-file cap/);
  const total = { ...LIMITS, maxTotalBytes: 5 };
  assert.deepEqual(scan({ "a.js": "1234", "b.js": "1234", "c.js": "1234" }, ALLOW, total).problems, [
    "scanned files exceed the 5 byte total cap",
  ]);
  const few = { ...LIMITS, maxEntries: 2 };
  assert.deepEqual(scan({ "a.js": "1", "b.js": "1", "c.js": "1" }, ALLOW, few).problems, [
    "more than 2 entries in the built output",
  ]);
  const shallow = { ...LIMITS, maxDepth: 1 };
  assert.deepEqual(scan({ "a/b/c/d.js": "1", "ok.js": "1" }, ALLOW, shallow).problems, [
    "a/b: nested deeper than 1 levels",
  ]);
});

test("a symlink is reported, not followed (the target's forbidden text is not read)", () => {
  // Mutation: use statSync instead of lstatSync / follow the link -> the link target is read and a different problem appears (red).
  const outside = mkdtempSync(path.join(tmpdir(), "built-output-outside-"));
  try {
    writeFileSync(path.join(outside, "t.js"), "lightningcss");
    const r = scan(CLEAN, ALLOW, LIMITS, (dir) => symlinkSync(path.join(outside, "t.js"), path.join(dir, "link.js")));
    assert.deepEqual(r.problems, ["link.js: symlink in the built output is not followed"]);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test("the real allowlist on a clean fixture passes, and a typescript-style Apache notice without markers is fine", () => {
  // Mutation: derive `allowed` from nothing (empty Set) -> the MIT marker below fails (red).
  const r = scan(
    { ...CLEAN, "chunks/ts.js": "/*! Copyright (c) Microsoft. Apache License. */\n/** @license MIT */" },
    REAL,
  );
  assert.deepEqual(r.problems, []);
  assert.equal(scan({ ...CLEAN, "chunks/b.js": "lightningcss-win32-x64-msvc" }, REAL).problems.length, 2);
});

test("@license probes: OR with an unknown id, a bare unknown id before an allowed one, a line comment followed by code, AGPL all fail", () => {
  // Mutation: restore the old rule (any allowed token passes) -> the first three go green (red); drop the line-comment cut (`lineComment ? [\"\\n\", ...]`) -> `// @license` followed by `MIT` on the next line passes (red); the `GPL-3.0` + `var x` probe is already caught by first-line extraction.
  const f = (t) => checkText("a.js", t, ".js", ALLOW).length;
  assert.equal(f("/** @license MIT OR GPL-3.0 */"), 1);
  assert.equal(f("/** @license GPL-2.0-only MIT */"), 1);
  assert.equal(f('// @license GPL-3.0\nvar x="MIT"'), 1);
  assert.equal(f("/** @license AGPL-3.0-or-later */"), 1);
  assert.equal(f("// @license\nMIT"), 1);
  assert.equal(f("/** @license MIT OR MPL-2.0 */"), 1);
});

test("@license accepted forms: block, line comment, AND of allowed ids, text after the comment ignored", () => {
  // Mutation: make badExpression always true -> red; read past the comment end (no cut) -> `GPL` after the comment breaks the block case (red).
  const f = (t) => checkText("a.js", t, ".js", ALLOW);
  assert.deepEqual(f("/** @license MIT */ var g='GPL-3.0';"), []);
  assert.deepEqual(f("// @license Apache-2.0\nvar g='GPL-3.0';"), []);
  assert.deepEqual(f("/*!\n * @license\n * MIT AND Apache-2.0\n * Copyright notice text follows\n */"), []);
});

test("SPDX now also needs every identifier allowlisted: MIT OR GPL-3.0 fails", () => {
  // Mutation: drop the `!allowed.has(t)` check in badExpression -> OR passes via evaluateExpression (red).
  assert.equal(checkText("a.js", "// SPDX-License-Identifier: MIT OR GPL-3.0\n", ".js", ALLOW).length, 1);
});

test("boundaries: a file exactly at the size cap passes, cap+1 fails; N entries pass, N+1 fail", () => {
  // Mutation: `st.size > limits.maxFileBytes` -> `>=` (cap case red); `entries > limits.maxEntries` -> `>=` (N case red).
  const cap = { ...LIMITS, maxFileBytes: 10 };
  assert.deepEqual(scan({ "a.js": "x".repeat(10) }, ALLOW, cap).problems, []);
  assert.equal(scan({ "a.js": "x".repeat(11) }, ALLOW, cap).problems.length, 1);
  const n = { ...LIMITS, maxEntries: 3 };
  assert.deepEqual(scan({ "a.js": "1", "b.js": "1", "c.js": "1" }, ALLOW, n).problems, []);
  assert.equal(scan({ "a.js": "1", "b.js": "1", "c.js": "1", "d.js": "1" }, ALLOW, n).problems.length, 1);
  assert.deepEqual(scan({ "a.js": "1234", "b.js": "1234" }, ALLOW, { ...LIMITS, maxTotalBytes: 8 }).problems, []);
});

test("a symlinked root and a symlinked directory are rejected, not followed", () => {
  // Mutation: use statSync for the root -> the symlinked root is scanned and passes (red); follow directory links -> inner text read (red).
  const outside = mkdtempSync(path.join(tmpdir(), "built-output-outside-"));
  const holder = mkdtempSync(path.join(tmpdir(), "built-output-holder-"));
  try {
    writeFileSync(path.join(outside, "t.js"), "lightningcss");
    symlinkSync(outside, path.join(holder, "rootlink"));
    assert.match(scanBuiltOutput(path.join(holder, "rootlink"), ALLOW).problems[0], /not a directory/);
    const r = scan(CLEAN, ALLOW, LIMITS, (dir) => symlinkSync(outside, path.join(dir, "dirlink")));
    assert.deepEqual(r.problems, ["dirlink: symlink in the built output is not followed"]);
  } finally {
    rmSync(outside, { recursive: true, force: true });
    rmSync(holder, { recursive: true, force: true });
  }
});

test("a FIFO (special file) is reported and never opened", { timeout: 20000 }, (t) => {
  // Mutation: delete the `!st.isFile()` branch -> the FIFO is opened (the injected open spy throws, so the problem list differs: red, without a real blocking open). Skipped where mkfifo is unavailable (e.g. Windows).
  const dir = mkdtempSync(path.join(tmpdir(), "built-output-fifo-"));
  try {
    writeFileSync(path.join(dir, "a.js"), "1");
    try {
      execFileSync("mkfifo", [path.join(dir, "p.js")]);
    } catch {
      t.skip("mkfifo unavailable");
      return;
    }
    const opened = [];
    const open = (f, flags) => {
      opened.push(path.basename(f));
      if (path.basename(f) === "p.js") throw new Error("FIFO must not be opened"); // a real open would block forever
      return openSync(f, flags);
    };
    assert.deepEqual(scanBuiltOutput(dir, ALLOW, LIMITS, { open }).problems, ["p.js: not a regular file"]);
    assert.deepEqual(opened, ["a.js"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each of .mjs .cjs .html .map is scanned for build-time package names", () => {
  // Mutation: remove any one extension from NEEDLE_EXTENSIONS -> that file stops reporting (red).
  const files = { "ok.js": "1" };
  for (const e of ["mjs", "cjs", "html", "map"]) files[`f.${e}`] = "lightningcss";
  const r = scan(files, { ...ALLOW, packages: [ALLOW.packages[0]] });
  assert.deepEqual(
    r.problems.map((p) => p.split(":")[0]),
    ["f.cjs", "f.html", "f.map", "f.mjs"],
  );
});

test("problems come out in file-name order for files created in reverse order", () => {
  // No mutation turns this red on a filesystem that already lists sorted (APFS, ext4 with dir_index may not); the `.sort()` guard is the reversed-readdir test below.
  const files = { "ok.js": "1" };
  for (const n of ["z", "y", "x", "c", "b", "a"]) files[`${n}.js`] = "lightningcss";
  const r = scan(files, { ...ALLOW, packages: [ALLOW.packages[0]] });
  const names = r.problems.map((p) => p.split(":")[0]);
  assert.deepEqual(names, [...names].sort());
});

test("an id hidden past the window is not judged on the cut text: @license and SPDX fail closed", () => {
  // Mutation: set `complete: true` / `complete: !(truncated && ...)` to always true -> the cut text `MIT AND MIT ...` passes (red).
  const hidden = `/** @license ${"MIT AND ".repeat(37)}MIT AND GPL-3.0 */`;
  assert.equal(checkText("a.js", hidden, ".js", ALLOW).length, 1);
  assert.match(checkText("a.js", hidden, ".js", ALLOW)[0], /not terminated/);
  const spdx = `// SPDX-License-Identifier: ${"MIT AND ".repeat(40)}GPL-3.0\n`;
  assert.match(checkText("a.js", spdx, ".js", ALLOW)[0], /SPDX marker not terminated/);
  // A marker near the end of the file with no terminator is complete (end of file ends it).
  assert.deepEqual(checkText("a.js", "// @license MIT", ".js", ALLOW), []);
  assert.deepEqual(checkText("a.js", "// SPDX-License-Identifier: MIT", ".js", ALLOW), []);
  // A long block comment is fine when the expression line ends inside the window.
  assert.deepEqual(checkText("a.js", `/** @license MIT\n * ${"text ".repeat(200)}\n */`, ".js", ALLOW), []);
});

test("a // inside a string before a block marker is not a line comment; MPL-2.0 markers fail", () => {
  // Mutation: `lineComment = prefix.includes("//")` (old rule) -> the multi-line block after `'http://x'` is cut at its first line end and fails (red). Dropping the MPL-2.0 cases' REAL allowlist cannot turn them green: MPL-2.0 is simply not an allowlisted id.
  const f = (t, a = ALLOW) => checkText("a.js", t, ".js", a);
  assert.deepEqual(f("var u='http://x'; /** @license\n * MIT */"), []);
  assert.equal(f("// @license\nMIT").length, 1);
  assert.equal(f("/** @license MPL-2.0 */", REAL).length, 1);
  assert.equal(f("// SPDX-License-Identifier: MPL-2.0\n", REAL).length, 1);
});

test("@license accepts `: ISC` and OR/AND between allowed ids; markers are checked in .mjs and .cjs", () => {
  // Mutation: drop `:` from the decoration strip -> `: ISC` fails (red); remove ".mjs"/".cjs" from MARKER_EXTENSIONS -> that case red.
  const f = (t, ext = ".js") => checkText(`a${ext}`, t, ext, REAL);
  assert.deepEqual(f("/** @license: ISC */"), []);
  assert.deepEqual(f("/** @license MIT OR Apache-2.0 */"), []);
  assert.equal(f("/** @license GPL-3.0 */", ".mjs").length, 1);
  assert.equal(f("/** @license GPL-3.0 */", ".cjs").length, 1);
});

test("duplicate allowlist names give one needle and one problem", () => {
  // Mutation: remove the `new Set(...)` in buildTimeNeedles -> two needles, two problems (red).
  const dup = { ...ALLOW, packages: [ALLOW.packages[0], { ...ALLOW.packages[0], version: "9.9.9" }] };
  assert.deepEqual(buildTimeNeedles(dup), ["lightningcss"]);
  assert.equal(checkText("a.js", "lightningcss", ".js", dup).length, 1);
});

test("an unreadable file is reported (injected open failure); entry order is sorted even if readdir is not", () => {
  // Mutation: drop the try/catch around open -> the scan throws (red); drop `.sort()` in the walk -> reversed order (red).
  const dir = mkdtempSync(path.join(tmpdir(), "built-output-ops-"));
  try {
    for (const n of ["a", "b", "c"]) writeFileSync(path.join(dir, `${n}.js`), "lightningcss");
    const failing = scanBuiltOutput(dir, ALLOW, LIMITS, {
      open: () => {
        throw new Error("EACCES");
      },
    });
    assert.deepEqual(failing.problems.slice(0, 3), ["a.js: not readable", "b.js: not readable", "c.js: not readable"]);
    const reversed = (d) => readdirSync(d).sort().reverse();
    const r = scanBuiltOutput(dir, ALLOW, LIMITS, { readdir: reversed });
    assert.deepEqual(
      r.problems.map((p) => p.split(":")[0]),
      ["a.js", "b.js", "c.js"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("window boundary at 299/300/301 chars after the marker, for @license and SPDX", () => {
  // Mutation: `start + WINDOW < text.length` -> `<=` makes the 300 @license case fail; `start + WINDOW >= text.length` -> `>` makes the 300 SPDX case fail (red).
  const f = (t) => checkText("a.js", t, ".js", ALLOW);
  for (const [n, ok] of [
    [295, true],
    [296, true],
    [297, false],
  ]) {
    const r = f(`// @license MIT${" ".repeat(n)}`); // chars after the marker: 4 + n = 299, 300, 301
    assert.equal(r.length, ok ? 0 : 1, `@license n=${n}`);
  }
  for (const [n, ok] of [
    [294, true],
    [295, true],
    [296, false],
  ]) {
    const r = f(`// SPDX-License-Identifier: MIT${" ".repeat(n)}`); // chars after the needle: 5 + n = 299, 300, 301
    assert.equal(r.length, ok ? 0 : 1, `SPDX n=${n}`);
  }
});

test("two // before a marker: the nearest one decides; CR-only and */ terminators; the earliest terminator wins", () => {
  // Mutation: `prefix.lastIndexOf` -> first `//` (indexOf) -> case 1 passes (red); drop "\r" from the SPDX stops -> case 2 fails (red);
  // `Math.min` -> `Math.max` over cuts -> case 3 fails (red).
  const f = (t) => checkText("a.js", t, ".js", ALLOW);
  assert.equal(f("// x /* y */ // @license\nMIT").length, 1);
  assert.deepEqual(f('// SPDX-License-Identifier: MIT\rvar x="GPL-3.0"'), []);
  assert.deepEqual(f("/* SPDX-License-Identifier: MIT */ // x\nfoo"), []);
});

test("parenthesised expressions pass in @license and SPDX; an unknown id inside parentheses fails", () => {
  // Mutation: drop `()` from the id split in badExpression -> `(MIT` is an unknown token (red).
  const f = (t) => checkText("a.js", t, ".js", ALLOW);
  assert.deepEqual(f("/** @license (MIT AND Apache-2.0) */"), []);
  assert.deepEqual(f("// SPDX-License-Identifier: (MIT AND Apache-2.0)\n"), []);
  assert.equal(f("/** @license (MIT AND GPL-3.0) */").length, 1);
});

test("20000 markers on one line are scanned in linear time", () => {
  // Mutation: restore per-marker `text.slice(lineStart, i)` + `lastIndexOf("//")` -> several seconds, over the 2 s bound (red). Timing bound is generous.
  const text = "@license ".repeat(20000);
  const t0 = Date.now();
  const r = checkText("a.js", text, ".js", ALLOW);
  assert.equal(r.length, 20000);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
});

test("cursor edges: // or /* ending exactly at the marker, and a // on an earlier line", () => {
  // Mutation: `nextSlash + 2 <= i` -> `< i` makes case 1 pass (red); `nextStar + 2 <= i` -> `< i` makes case 2 fail (red);
  // `lastSlash >= lineStart` -> `>= 0` makes case 3 fail (red). Case 4 must fail under every variant: a GPL marker never passes.
  const f = (t) => checkText("a.js", t, ".js", ALLOW);
  assert.equal(f("//@license\nMIT").length, 1); // `//` ends at the marker: a line comment, so the next line is not read
  assert.deepEqual(f("// /*@license\nMIT*/"), []); // `/*` ends at the marker and follows the `//`: a block comment
  assert.deepEqual(f("/* a // b\n @license\nMIT */"), []); // the `//` is on an earlier line (inside a block comment): not a line comment
  assert.equal(f("/* a // b\n @license\nGPL-3.0 */").length, 1);
});
