// Hardening pin: --host-resolver-rules applies only to direct connections, so a harness that relies on it to keep traffic on the machine
// must also launch Chrome with --no-proxy-server (otherwise a system or PAC proxy receives CONNECT github.com:443). Hosted Linux runners
// have no proxy, so this is hardening, not a behaviour fix.
// Source-level pin, strict: for every resolver rule, the "--no-proxy-server" string literal must be an element of the SAME innermost array
// literal (the launch args), after comments are removed. A flag in a trailing comment, in another array or in an unrelated constant fails.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const HARNESSES = ["run.mjs", "phaseTiming.mjs", "tierATiming.mjs", "productPathLib.mjs", "optionsJourneyRun.mjs"];

/** Source without block and line comments (string contents containing // such as URLs are kept: a // preceded by ":" is not a comment). */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

/** Text of the innermost array literal enclosing `idx`, or null. Brackets inside the args are only the array's own. */
function innermostArray(src, idx) {
  let depth = 0;
  let start = -1;
  for (let i = idx; i >= 0; i--) {
    const c = src[i];
    if (c === "]") depth += 1;
    else if (c === "[") {
      if (depth === 0) {
        start = i;
        break;
      }
      depth -= 1;
    }
  }
  if (start < 0) return null;
  depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === "[") depth += 1;
    else if (src[i] === "]" && --depth === 0) return src.slice(start, i + 1);
  }
  return null;
}

/** Every resolver-rule occurrence whose innermost array lacks the flag, as offsets. */
function unprotectedRules(source) {
  const src = stripComments(source);
  const bad = [];
  let at = src.indexOf("--host-resolver-rules");
  let n = 0;
  while (at >= 0) {
    n += 1;
    const arr = innermostArray(src, at);
    if (arr === null || !/["'`]--no-proxy-server["'`]/.test(arr)) bad.push(at);
    at = src.indexOf("--host-resolver-rules", at + 1);
  }
  return { rules: n, bad };
}

for (const f of HARNESSES)
  test(`${f}: every resolver-rule launch array also contains --no-proxy-server`, () => {
    const { rules, bad } = unprotectedRules(fs.readFileSync(path.join(here, f), "utf8"));
    assert.ok(rules >= 1, `${f} no longer sets a resolver rule: update this pin`);
    assert.deepEqual(bad, [], `${f} sets a resolver rule in an array without --no-proxy-server`);
  });

test("unprotectedRules rejects a flag in a comment, another array or an unrelated constant, and accepts the same array", () => {
  const ok = `const a = [\n "--x",\n "--no-proxy-server",\n "--host-resolver-rules=MAP * ~NOTFOUND",\n];`;
  assert.deepEqual(unprotectedRules(ok).bad, []);
  const nested = `const a = [...(c ? [\n "--no-proxy-server",\n \`--host-resolver-rules=\${p}\`,\n ] : [])];`;
  assert.deepEqual(unprotectedRules(nested).bad, []);
  const comment = `const a = [\n "--host-resolver-rules=MAP * ~NOTFOUND", // "--no-proxy-server"\n];`;
  assert.equal(unprotectedRules(comment).bad.length, 1);
  const blockComment = `const a = [\n "--host-resolver-rules=x", /* "--no-proxy-server" */\n];`;
  assert.equal(unprotectedRules(blockComment).bad.length, 1);
  const constant = `const NP = "--no-proxy-server";\nconst a = [\n "--host-resolver-rules=x",\n];`;
  assert.equal(unprotectedRules(constant).bad.length, 1);
  const other = `const b = ["--no-proxy-server"];\nconst a = [\n "--host-resolver-rules=x",\n];`;
  assert.equal(unprotectedRules(other).bad.length, 1);
  const outer = `const a = ["--no-proxy-server", ...(c ? [\n "--host-resolver-rules=x",\n ] : [])];`;
  assert.equal(unprotectedRules(outer).bad.length, 1);
});
