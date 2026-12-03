import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SCOPE_LIMITS } from "./scope.mjs";
import { buildShardPayload, extractDefs, importedNames, rotateTokens, selectAuxTokens, selectTokens, sha256, uniqueDefs, usageLines, validateTargets } from "./tokens.mjs";

const PY = [
  "import os",
  "class Registry:",
  "    def register(self, name):",
  "        return name",
  "    def lookup(self, name):",
  "        return name",
  "",
  "def helper_one():",
  "    return 1",
  "def helper_one():",
  "    return 2",
  "# Registry is documented here, comment only",
  "def user_a(r):",
  "    return Registry()",
  "def user_b(r):",
  "    return r.register('x') + helper_one()",
  "def user_c(r):",
  "    return r.lookup('x')",
  "def user_d(): return Registry",
].join("\n");

test("python defs: unique vs duplicated names", () => {
  assert.deepEqual(extractDefs("python", PY).get("helper_one"), [8, 10]);
  const u = uniqueDefs("python", PY);
  assert.equal(u.Registry, 2);
  assert.equal("helper_one" in u, false, "names defined twice are ambiguous and excluded");
});

test("typescript defs", () => {
  const src = "export const makeUrl = (a: string) => a;\nexport async function loadAll() {}\ninterface Opts { a: 1 }\nexport type Mode = 'a';\nclass Thing {}\nexport default function* gen() {}";
  assert.deepEqual(uniqueDefs("typescript", src), { makeUrl: 1, loadAll: 2, Opts: 3, Mode: 4, Thing: 5, gen: 6 });
  assert.throws(() => extractDefs("ruby", ""), RangeError);
});

test("usageLines skips the definition, comment-only lines, near lines and over-long lines", () => {
  const lines = PY.split("\n");
  assert.deepEqual(usageLines("Registry", 2, lines), [14, 19]);
  const long = [...lines];
  long[13] = `    return Registry() + ${"x".repeat(120)}`;
  assert.deepEqual(usageLines("Registry", 2, long), [19]);
  assert.deepEqual(usageLines("regist", 2, lines), [], "word boundary, not substring");
});

test("selectTokens is deterministic, sha-sensitive and records the rule", () => {
  const args = { lang: "python", source: PY, sha: "a".repeat(40), path: "m.py", count: 2 };
  const one = selectTokens(args), two = selectTokens(args);
  assert.deepEqual(one, two);
  assert.equal(one.length, 2);
  for (const t of one) {
    assert.equal(t.rule, "v1h-token-rule-1");
    assert.ok(t.word.length >= 4);
    assert.notEqual(t.usageLine, t.defLine);
    assert.ok(PY.split("\n")[t.usageLine - 1].includes(t.word));
  }
  const other = selectTokens({ ...args, sha: "b".repeat(40) });
  assert.notDeepEqual(other.map((t) => t.rank), one.map((t) => t.rank));
  assert.equal(one[0].rank, sha256(`${"a".repeat(40)}:m.py:${one[0].word}`));
  assert.ok(one[0].rank < one[1].rank, "ranked by hash ascending");
});

test("selectTokens excludes ambiguous and unused names", () => {
  const words = selectTokens({ lang: "python", source: PY, sha: "c".repeat(40), path: "m.py", count: 10 }).map((t) => t.word);
  assert.equal(words.includes("helper_one"), false);
  assert.equal(words.includes("user_a"), false, "defined but never used");
});

test("buildShardPayload carries identity, pads to >= 1500 entries, reports real count", () => {
  const { payload, real_entries, entries } = buildShardPayload({ repo: "o/r", sha: "d".repeat(40), path: "m.py", lang: "python", source: PY });
  assert.equal(payload.repo, "o/r");
  assert.equal(payload.sha, "d".repeat(40));
  assert.equal(payload.path, "m.py");
  assert.equal(payload.defs.Registry, 2);
  assert.equal(entries, 1500);
  assert.ok(real_entries < 20);
});

const targets = JSON.parse(fs.readFileSync(fileURLToPath(new URL("./targets.json", import.meta.url)), "utf8"));

test("checked-in targets.json is valid: >= 6 pinned files, python and typescript, soft pairs, stale controls", () => {
  assert.deepEqual(validateTargets(targets), []);
  assert.ok(targets.files.length >= 6);
  for (const f of targets.files) assert.match(f.sha, /^[0-9a-f]{40}$/);
});

test("validateTargets rejects branch refs, short shas, cross-repo soft pairs and non-refusing controls", () => {
  const bad = structuredClone(targets);
  bad.files[0].sha = "main";
  bad.soft_nav_pairs.push({ from: "blinker-base", to: "ufo-url" });
  bad.stale_controls[0].expect = "ANSWERED";
  bad.stale_controls[1].stale_sha = bad.files.find((f) => f.id === bad.stale_controls[1].file).sha;
  const errs = validateTargets(bad).join("\n");
  assert.match(errs, /itsdangerous-serializer: sha must be 40 hex/);
  assert.match(errs, /soft pair blinker-base->ufo-url must share repo and sha/);
  assert.match(errs, /expect must be REFUSED/);
  assert.match(errs, /stale_sha must be a different/);
});

const AUX_PY = [
  "import weakref",
  "from collections import OrderedDict, deque as dq",
  "class A:",
  "    def process(self):",
  "        return 1",
  "class B:",
  "    def process(self):",
  "        return 2",
  "",
  "",
  "",
  "",
  "def runner(x):",
  "    return x.process() + weakref.ref(x)",
  "def other(y):",
  "    return OrderedDict()",
].join("\n");

test("importedNames parses python and typescript imports", () => {
  assert.deepEqual([...importedNames("python", AUX_PY)].sort(), ["OrderedDict", "dq", "weakref"]);
  const ts = 'import type { A, B as C } from "x";\nimport def, { d } from "y";\nconst z = 1;';
  assert.deepEqual([...importedNames("typescript", ts)].sort(), ["A", "C", "d", "def"]);
});

test("selectAuxTokens picks a multi-candidate and a no-definition name, expecting MISS, deterministically", () => {
  const args = { lang: "python", source: AUX_PY, sha: "e".repeat(40), path: "m.py" };
  const a = selectAuxTokens(args);
  assert.deepEqual(a, selectAuxTokens(args));
  const multi = a.find((t) => t.aux === "aux_multi_candidate"), none = a.find((t) => t.aux === "aux_no_definition");
  assert.equal(multi.word, "process");
  assert.equal(multi.defLine, null);
  assert.equal(multi.expect, "MISS");
  assert.equal(multi.usageLine, 14);
  assert.ok(["OrderedDict", "weakref"].includes(none.word));
  assert.ok(AUX_PY.split("\n")[none.usageLine - 1].includes(none.word));
  assert.ok(!AUX_PY.split("\n")[none.usageLine - 1].startsWith("import"));
});

test("scope_limits name the known threats to validity", () => {
  const text = SCOPE_LIMITS.join(" ");
  for (const needle of [/regex-built shard/, /circular/, /single-candidate/, /One machine/, /programmatic click/, /pointerdown/, /dependent/, /branch-name URLs/]) assert.match(text, needle);
});

test("rotateTokens makes the first (cold) token of successive visits cover every token exactly once per cycle", () => {
  const toks = ["a", "b", "c", "d", "e"];
  const firsts = [1, 2, 3, 4, 5].map((v) => rotateTokens(toks, v)[0]);
  assert.deepEqual(firsts, toks);
  assert.equal(rotateTokens(toks, 6)[0], "a");
  assert.deepEqual(rotateTokens(toks, 3), ["c", "d", "e", "a", "b"]);
  assert.deepEqual(toks, ["a", "b", "c", "d", "e"], "input not mutated");
});
