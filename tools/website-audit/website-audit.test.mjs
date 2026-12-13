import assert from "node:assert/strict";
import { test } from "node:test";
import { action, baseClass, extractRelativeLinks, extractRepoLinks, finalClass, scanText } from "./website-audit.mjs";

test("scanText flags workstation paths and private packet references with line numbers", () => {
  const hits = scanText("ok\ncd ~/work\nsee founder-test/x\n/tmp/a");
  assert.deepEqual(hits, [
    { line: 2, kind: "workstation path" },
    { line: 3, kind: "private-packet reference" },
    { line: 4, kind: "workstation path" },
  ]);
});

test("scanText leaves clean text and plain slashes alone", () => {
  assert.deepEqual(scanText("a/b/c and http://localhost:3000"), []);
});

test("extractRepoLinks returns branch and path without anchors", () => {
  const t =
    "[a](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/mvp-1.0/docs/x.md#h) and https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/1";
  assert.deepEqual(extractRepoLinks(t), [{ line: 1, branch: "mvp-1.0", path: "docs/x.md" }]);
});

test("extractRelativeLinks strips anchors", () => {
  assert.deepEqual(extractRelativeLinks("[a](../limitations.md#x) [b](https://e.com)"), [
    { line: 1, target: "../limitations.md" },
  ]);
});

test("classification: override, internal rule and exposure interplay", () => {
  assert.equal(baseClass("docs/discovery/threat-model-draft.md"), "internal-only");
  assert.equal(baseClass("docs/discovery/adr/0014-human-authorization-workflow.md"), "internal-only");
  assert.equal(baseClass("docs/discovery/adr/0001-build-vs-reuse.md"), "public-candidate");
  assert.equal(finalClass("public-candidate", true, 1), "needs-scrub");
  assert.equal(finalClass("public-candidate", false, 0), "public-ready (pattern scan only)");
  assert.equal(finalClass("internal-only", true, 0), "internal-only (linked: owner decision)");
  assert.match(action("needs-scrub", true, 1), /scrub or unlink/);
});
