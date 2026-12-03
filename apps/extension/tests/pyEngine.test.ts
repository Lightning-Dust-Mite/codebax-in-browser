import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OFFSCREEN_PROFILE } from "../scripts/offscreenAstLint.ts";
import {
  checkTypeshedData,
  ENGINE_FILE,
  ENGINE_PROFILE,
  type EngineLock,
  EVAL_STRING_DETAIL,
  HELPER_DETAIL,
  isLockable,
  type ReviewedFinding,
  scanEngine,
  TIMER_DETAIL,
  TYPESHED_FILE,
  validateLock,
  verifyPyEngine,
  ZERO_SET,
} from "../scripts/pyEngine.ts";

const JUST = "synthetic fixture justification long enough to pass the lock validation";
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const rf = (
  rule: string,
  detail: string,
  count: number,
  status: ReviewedFinding["status"] = "reviewed",
): ReviewedFinding => ({
  rule,
  detail,
  count,
  status,
  justification: JUST,
});

// One small engine that contains every reviewed shape exactly once (constructor name compare twice, as the real bundle does).
const BASE_ENGINE = [
  'function g(){if("object"==typeof globalThis)return globalThis;try{return this||Function("return this")()}catch(e){if("object"==typeof window)return window}}',
  "(e8=V||(V={})).Text=1,e8.Function=3;",
  "var o={Function:31};",
  "var n=Function.prototype.toString.call(f);",
  'var c=t==="x"||"eval"===t;',
  "function z(e,t){return null!=e.constructor&&null!=e.constructor.name&&e.constructor.name===t.name}",
  "function tm(e){return setTimeout(e,0)}",
  "var r=/[\\u0000-\\u001f]/;",
  'var s="[\\uFEFF]";',
  "var b=typeof SharedArrayBuffer;var a=Atomics.load(x);",
  "",
].join("\n");
const BASE_FINDINGS: ReviewedFinding[] = [
  rf("function-name", HELPER_DETAIL, 1),
  rf("function-name", "member name assigned a constant", 1),
  rf("function-name", "object literal key with a numeric value", 1),
  rf("function-name", "Function.prototype.toString.call(x)", 1),
  rf("string-compare", EVAL_STRING_DETAIL, 1),
  rf("constructor-read", "x.constructor operand of a comparison", 1),
  rf("constructor-read", "x.constructor.name operand of a comparison", 2),
  rf("timer-call", TIMER_DETAIL, 1),
  rf("unicode-escape", "regex literal /[\\u0000-\\u001f]/", 1),
  rf("unicode-escape", 'string literal "[\\uFEFF]"', 1),
  rf("shared-memory-name", "SharedArrayBuffer", 1, "reviewed-unverified"),
  rf("shared-memory-name", "Atomics", 1, "reviewed-unverified"),
];
const BASE_TYPESHED = 'self.codebaxTypeshedStdlib = {"VERSIONS":"a: 3.0-","os/__init__.pyi":"x \\u003c y"};\n';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function fixture(engine = BASE_ENGINE, typeshed = BASE_TYPESHED, findings = BASE_FINDINGS) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "py-engine-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, ENGINE_FILE), engine);
  fs.writeFileSync(path.join(dir, TYPESHED_FILE), typeshed);
  const lock: EngineLock = {
    version: 1,
    pyright: { version: "1.1.415", commit: "1205312ab1ac970ac49b5e0f0cb1967a3e720e5e" },
    build: { pnpm: "11.21.0", lockfileSha256: "0".repeat(64) },
    overlaySources: {},
    files: {
      [ENGINE_FILE]: { sha256: sha(engine), bytes: Buffer.byteLength(engine) },
      [TYPESHED_FILE]: { sha256: sha(typeshed), bytes: Buffer.byteLength(typeshed) },
    },
    reviewedFindings: findings.map((f) => ({ ...f })),
  };
  return { dir, lock };
}
const run = (engine: string, findings = BASE_FINDINGS, typeshed = BASE_TYPESHED) => {
  const { dir, lock } = fixture(engine, typeshed, findings);
  return verifyPyEngine(dir, lock);
};
const messages = (v: { errors: string[] }): string => v.errors.join("\n");

describe("verifyPyEngine baseline", () => {
  it("passes when bytes, size and the finding multiset equal the lock", () => {
    const { dir, lock } = fixture();
    const v = verifyPyEngine(dir, lock);
    expect(v.errors).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.observed.reduce((n, o) => n + o.count, 0)).toBe(13);
  });
  it("validates the synthetic lock", () => {
    expect(validateLock(fixture().lock)).toEqual([]);
  });
});

describe("byte, size and multiset mutations", () => {
  it("fails when one byte of the engine changes (same length)", () => {
    const { dir, lock } = fixture();
    const p = path.join(dir, ENGINE_FILE);
    const bytes = fs.readFileSync(p);
    bytes[bytes.length - 2] = (bytes[bytes.length - 2] as number) ^ 1;
    fs.writeFileSync(p, bytes);
    const v = verifyPyEngine(dir, lock);
    expect(v.ok).toBe(false);
    expect(messages(v)).toContain("sha256");
    expect(messages(v)).not.toContain("bytes !=");
  });
  it("fails when one byte of the typeshed data changes", () => {
    const { dir, lock } = fixture();
    const p = path.join(dir, TYPESHED_FILE);
    const bytes = fs.readFileSync(p);
    bytes[30] = (bytes[30] as number) ^ 1;
    fs.writeFileSync(p, bytes);
    expect(verifyPyEngine(dir, lock).ok).toBe(false);
  });
  it("fails on a wrong locked size", () => {
    const { dir, lock } = fixture();
    lock.files[ENGINE_FILE].bytes += 1;
    const v = verifyPyEngine(dir, lock);
    expect(v.ok).toBe(false);
    expect(messages(v)).toContain("bytes != locked");
  });
  it("fails when a locked file is missing", () => {
    const { dir, lock } = fixture();
    fs.rmSync(path.join(dir, TYPESHED_FILE));
    expect(messages(verifyPyEngine(dir, lock))).toContain("missing");
  });
  it("fails when a finding is added to the engine (lock rebuilt for the new bytes)", () => {
    const v = run(`${BASE_ENGINE}var q=/[\\u0041]/;\n`);
    expect(v.ok).toBe(false);
    expect(messages(v)).toContain("observed 1, locked 0");
  });
  it("fails when a finding is removed from the engine", () => {
    const v = run(BASE_ENGINE.replace("function tm(e){return setTimeout(e,0)}\n", ""));
    expect(v.ok).toBe(false);
    expect(messages(v)).toContain("observed 0, locked 1");
  });
  it("fails when a count in the lock changes", () => {
    for (let i = 0; i < BASE_FINDINGS.length; i++) {
      const findings = BASE_FINDINGS.map((f, j) => (j === i ? { ...f, count: f.count + 1 } : f));
      const v = run(BASE_ENGINE, findings);
      expect(v.ok, `entry ${i}`).toBe(false);
    }
  });
  it("fails when a locked finding is dropped from the lock", () => {
    for (let i = 0; i < BASE_FINDINGS.length; i++) {
      expect(
        run(
          BASE_ENGINE,
          BASE_FINDINGS.filter((_, j) => j !== i),
        ).ok,
        `entry ${i}`,
      ).toBe(false);
    }
  });
  it("fails on an unparsable engine instead of passing", () => {
    expect(messages(run("function ("))).toContain("cannot be verified");
  });
});

// Every zero-set construct, one snippet each. The lock is the baseline lock: the engine fails because of the construct itself.
const ZERO_SNIPPETS: Record<string, string> = {
  Worker: 'var w=new Worker("x");',
  // The shape the OFFSCREEN profile honours (ADR-0010, Option A) is still a zero-set finding inside the engine.
  "approved offscreen Worker shape": 'var w=new Worker("/pyWorker.js");',
  SharedWorker: 'var w=new SharedWorker("x");',
  "eval call": 'eval("1");',
  "eval via self": 'self["ev"+"al"]("1");',
  "Function call other": 'var f=Function("return 1");',
  "new Function": 'var f=new Function("a","return a");',
  "Function alias": "var F=Function;var g=F;",
  "constructor call": 'var f=x.constructor("return 1");',
  "constructor index": 'var f=x["constructor"];',
  WebAssembly: "WebAssembly.instantiate(b);",
  "dynamic import": 'import("x");',
  "static import": 'import x from "y";',
  fetch: 'fetch("u");',
  XMLHttpRequest: "var x=new XMLHttpRequest();",
  WebSocket: 'var s=new WebSocket("u");',
  WebTransport: 'var s=new WebTransport("u");',
  EventSource: 'var s=new EventSource("u");',
  sendBeacon: 'navigator.sendBeacon("u");',
  RTCPeerConnection: "var s=new RTCPeerConnection();",
  BroadcastChannel: 'var s=new BroadcastChannel("c");',
  importScripts: 'importScripts("a.js");',
  Image: "var i=new Image();",
  serviceWorker: "var s=navigator.serviceWorker;",
  "string timer": 'setTimeout("alert(1)",0);',
  "timer other delay": "setTimeout(e,5);",
  "setInterval call": "setInterval(e,0);",
  "string eval elsewhere": 'var k=self["eval"];',
};

describe("the engine profile does not carry the offscreen Worker allowance", () => {
  const SITE = 'var w=new Worker("/pyWorker.js");';
  it("scans with workerConstructShape off, derived from the offscreen profile", () => {
    expect(OFFSCREEN_PROFILE.workerConstructShape).toBe(true);
    expect(ENGINE_PROFILE.workerConstructShape).toBe(false);
    expect(ENGINE_PROFILE).toEqual({ ...OFFSCREEN_PROFILE, workerConstructShape: false });
  });
  it("is the profile the scan actually passes to the classifier (behaviour is identical today by fall-through, so pin the source)", () => {
    const src = fs.readFileSync(new URL("../scripts/pyEngine.ts", import.meta.url), "utf8");
    expect(src).toContain('classify(node, found, markers, "", ENGINE_PROFILE);');
    expect(src).not.toMatch(/classify\([^)]*OFFSCREEN_PROFILE\)/);
  });
  it("fails the approved shape inside engine bytes with a lock rebuilt for exactly those bytes", () => {
    const engine = `${BASE_ENGINE}${SITE}\n`;
    const { dir, lock } = fixture(engine);
    lock.reviewedFindings = run(engine).observed.map((o) =>
      rf(o.rule, o.detail, o.count, o.rule === "shared-memory-name" ? "reviewed-unverified" : "reviewed"),
    );
    expect(validateLock(lock)).toEqual([]);
    const v = verifyPyEngine(dir, lock);
    expect(v.ok).toBe(false);
    expect(v.errors.join("\n")).toContain("reference to Worker");
    expect(scanEngine(engine).violations.join("\n")).toContain("reference to Worker");
  });
  it("fails the approved shape in typeshed bytes (data only), lock rebuilt for those bytes", () => {
    const typeshed = `self.codebaxTypeshedStdlib = {"VERSIONS":"a"};${SITE}\n`;
    const v = run(BASE_ENGINE, BASE_FINDINGS, typeshed);
    expect(v.ok).toBe(false);
    expect(v.errors.join("\n")).toContain(`${TYPESHED_FILE}: typeshed module: 2 statements, expected exactly 1`);
    const inValue = `self.codebaxTypeshedStdlib = {"VERSIONS":new Worker("/pyWorker.js")};\n`;
    expect(run(BASE_ENGINE, BASE_FINDINGS, inValue).ok).toBe(false);
  });
});

describe("hard zero set", () => {
  it("covers every name in the documented zero set", () => {
    const text = Object.values(ZERO_SNIPPETS).join("\n");
    for (const name of ZERO_SET) expect(text, name).toContain(name);
  });
  const zeroViolation = /zero set|unreviewed|more than one rspack/;
  for (const [name, snippet] of Object.entries(ZERO_SNIPPETS)) {
    it(`the scan itself reports ${name}, whatever the lock says`, () => {
      const engine = `${BASE_ENGINE}${snippet}\n`;
      // Independent of validateLock and of any lock: the scan result alone must carry the violation.
      expect(scanEngine(engine).violations.length).toBeGreaterThan(0);
      const v = run(engine);
      expect(v.ok).toBe(false);
      expect(v.errors.some((e) => e.startsWith(`${ENGINE_FILE}:`) && zeroViolation.test(e))).toBe(true);
    });
    it(`still fails on ${name} with a lock that is valid and equals the observed multiset`, () => {
      const engine = `${BASE_ENGINE}${snippet}\n`;
      const { dir, lock } = fixture(engine);
      // Every observed finding is lockable by construction, so this lock validates and matches the scan exactly: only the zero set can fail it.
      lock.reviewedFindings = run(engine).observed.map((o) =>
        rf(o.rule, o.detail, o.count, o.rule === "shared-memory-name" ? "reviewed-unverified" : "reviewed"),
      );
      expect(validateLock(lock)).toEqual([]);
      const v = verifyPyEngine(dir, lock);
      expect(v.ok).toBe(false);
      expect(v.errors.filter((e) => !e.includes("zero set") && !e.includes("unreviewed"))).toEqual([]);
    });
  }
  const ADVERSARIAL: Record<string, string> = {
    "escaped identifier Worker": 'var w=new Wor\\u{6b}er("x");',
    "escaped identifier fetch": 'fet\\u0063h("u");',
    "self.Worker": 'var w=new self.Worker("x");',
    "globalThis folded key": 'var w=globalThis["Wor"+"ker"];',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: engine source text that contains a literal `${`
    "template folded key": 'var w=self[`Wor${"ker"}`];',
    "tagged Function template": "var f=Function`return 1`;",
    "constructor.constructor call": 'var f=x.constructor.constructor("return 1")();',
    "constructor chain via name": 'var f=x.constructor.name.constructor("return 1");',
    "helper with an extra try statement":
      'function g(){if("object"==typeof globalThis)return globalThis;try{h();return this||Function("return this")()}catch(e){}}',
    "helper with a different string":
      'function g(){if("object"==typeof globalThis)return globalThis;try{return this||Function("return 1")()}catch(e){}}',
    "helper with && instead of ||":
      'function g(){if("object"==typeof globalThis)return globalThis;try{return this&&Function("return this")()}catch(e){}}',
    "helper without the call result invoked":
      'function g(){if("object"==typeof globalThis)return globalThis;try{return this||Function("return this")}catch(e){}}',
    "helper without a catch clause":
      'function g(){if("object"==typeof globalThis)return globalThis;try{return this||Function("return this")()}finally{}}',
    "constant string timer": 'setTimeout("a"+"b",0);',
  };
  for (const [name, snippet] of Object.entries(ADVERSARIAL)) {
    it(`the scan reports the adversarial case: ${name}`, () => {
      const engine = `${BASE_ENGINE}${snippet}\n`;
      expect(scanEngine(engine).violations.length).toBeGreaterThan(0);
      expect(run(engine).ok).toBe(false);
    });
  }
  it("the scan reports a second helper site on its own, and the multiset fails with the baseline lock", () => {
    const helper = BASE_ENGINE.split("\n")[0] as string;
    const engine = `${BASE_ENGINE}${helper}\n`;
    expect(scanEngine(engine).helperSites).toBe(2);
    expect(scanEngine(engine).violations.join("\n")).toMatch(/more than one rspack global helper/);
    const v = run(engine);
    expect(v.ok).toBe(false);
    expect(messages(v)).toMatch(/more than one rspack global helper/);
    expect(messages(v)).toContain("observed 2, locked 1");
  });
  it("rejects a lock that lists count 2 for the helper", () => {
    const helper = BASE_ENGINE.split("\n")[0] as string;
    const findings = BASE_FINDINGS.map((f) => (f.detail === HELPER_DETAIL ? { ...f, count: 2 } : f));
    const v = run(`${BASE_ENGINE}${helper}\n`, findings);
    expect(v.ok).toBe(false);
    expect(messages(v)).toContain("exactly 1");
  });
  it('fails on an unguarded Function("return this") that is not the enumerated helper', () => {
    const engine = `${BASE_ENGINE}var q=this||Function("return this")();\n`;
    expect(scanEngine(engine).violations.join("\n")).toContain("zero set");
    expect(run(engine).ok).toBe(false);
  });
  it("fails on a helper whose guard is not the typeof globalThis early return", () => {
    const helper =
      'function g(){if("object"==typeof window)return window;try{return this||Function("return this")()}catch(e){}}';
    const engine = BASE_ENGINE.replace(BASE_ENGINE.split("\n")[0] as string, helper);
    expect(scanEngine(engine).violations.join("\n")).toContain("zero set");
    expect(run(engine).ok).toBe(false);
  });
  it("rejects lock entries outside the vocabulary", () => {
    for (const [rule, detail] of [
      ["reference", "reference to Worker"],
      ["function-name", 'Function("return 1")'],
      ["string-compare", '"fetch" operand of a comparison'],
      ["timer-call", "setTimeout(<string>, 0)"],
      ["shared-memory-name", "WebAssembly"],
      ["dynamic import", "import()"],
    ] as const) {
      expect(isLockable(rule, detail), `${rule} ${detail}`).toBe(false);
      const { lock } = fixture(BASE_ENGINE, BASE_TYPESHED, [...BASE_FINDINGS, rf(rule, detail, 1)]);
      expect(validateLock(lock).join("\n")).toContain("lockable vocabulary");
    }
  });
  it("requires a justification and an unverified status for shared memory names", () => {
    const { lock } = fixture();
    lock.reviewedFindings[0] = { ...(lock.reviewedFindings[0] as ReviewedFinding), justification: "" };
    expect(validateLock(lock).join("\n")).toContain("justification");
    const l2 = fixture().lock;
    l2.reviewedFindings = l2.reviewedFindings.map((f) =>
      f.rule === "shared-memory-name" ? { ...f, status: "reviewed" as const } : f,
    );
    expect(validateLock(l2).join("\n")).toContain("unverified");
  });
});

describe("typeshed module as data", () => {
  it("accepts the exact shape", () => {
    expect(checkTypeshedData(BASE_TYPESHED)).toEqual([]);
  });
  const bad: Record<string, string> = {
    "second statement": `${BASE_TYPESHED}alert(1);\n`,
    "statement before": `alert(1);\n${BASE_TYPESHED}`,
    "non-string value": 'self.codebaxTypeshedStdlib = {"a":1};\n',
    "template value": 'self.codebaxTypeshedStdlib = {"a":`x`};\n',
    "computed value": 'self.codebaxTypeshedStdlib = {"a":"x"+"y"};\n',
    "call value": 'self.codebaxTypeshedStdlib = {"a":f()};\n',
    "wrong target": 'self.other = {"a":"b"};\n',
    "wrong object": 'globalThis.codebaxTypeshedStdlib = {"a":"b"};\n',
    "not an object": 'self.codebaxTypeshedStdlib = "a";\n',
    "method member": 'self.codebaxTypeshedStdlib = {"a":"b",f(){}};\n',
    "spread member": "self.codebaxTypeshedStdlib = {...x};\n",
    "identifier key": 'self.codebaxTypeshedStdlib = {a:"b"};\n',
    "empty object": "self.codebaxTypeshedStdlib = {};\n",
    "var declaration": 'var codebaxTypeshedStdlib = {"a":"b"};\n',
    "syntax error": 'self.codebaxTypeshedStdlib = {"a":"b"\n',
    empty: "",
  };
  for (const [name, text] of Object.entries(bad)) {
    it(`rejects ${name}`, () => {
      expect(checkTypeshedData(text).length).toBeGreaterThan(0);
      expect(run(BASE_ENGINE, BASE_FINDINGS, text).ok).toBe(false);
    });
  }
});

// DOCUMENTED LIMITS (see the header of scripts/pyEngine.ts). These pin what the static scan does NOT see, so a change in behaviour is
// noticed and reviewed. They are not endorsements: the sha256 pin and a human byte review are the real control.
describe("documented scanner limits", () => {
  const scan = (snippet: string) => scanEngine(`${snippet}\n`);
  it("the timer rule is shape-only: a non-constant first argument is accepted as a function", () => {
    const s = scan('setTimeout("a"+q,0);');
    expect(s.violations).toEqual([]);
    expect(s.observed).toEqual([{ rule: "timer-call", detail: TIMER_DETAIL }]);
  });
  it("member-form timers are not observed", () => {
    const s = scan("self.setTimeout(q,0);");
    expect(s.violations).toEqual([]);
    expect(s.observed).toEqual([]);
  });
  it("names built by concat, a variable substitution or runtime code are not seen", () => {
    for (const snippet of [
      'var a=self["Wor".concat("ker")];',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: engine source text that contains a literal `${`
      'var k="ker";var a=self[`Wor${k}`];',
      'var a=self[["re","koW"].reverse().join("")];',
      'var a=self[atob("V29ya2Vy")];',
    ])
      expect(scan(snippet).violations, snippet).toEqual([]);
  });
  it("unicode escapes inside template literal parts are not inspected", () => {
    expect(scan("var a=`\\\\u$" + "{x}`;").observed).toEqual([]);
    expect(scan("var a=`\\\\u003c`;").observed).toEqual([
      { rule: "unicode-escape", detail: "string literal `\\\\u003c`" },
    ]);
  });
});
