// Guest-side probe sources and the guest evaluation helper shared by node-smoke-child.ts and its unit tests. The only import is node:vm: the
// child runs under node --permission and may read only itself and this file.
import vm from "node:vm";

// ---- evaluating guest source -------------------------------------------------------------------------------------------------------------
// EVERY evaluation of guest source (shim, probes, the bundle) goes through runGuest. Dynamic `import()` in guest code needs a host hook; without
// one node rejects with a HOST-realm error (ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING) whose constructor.constructor reaches the host `process`.
// With the hook, and with node started with --experimental-vm-modules (without the flag node still rejects with a host error,
// ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG), the hook throws a PRIMITIVE string, which the guest sees as the rejection value. A string has the
// guest realm's String, so its constructor chain stays in the guest (verified by the sweep below, not assumed). The hook never loads anything.
export const DYNAMIC_IMPORT_REJECTION = "dynamic import is not available in the smoke guest";
const importHook = (): never => {
  throw DYNAMIC_IMPORT_REJECTION;
};

export function createGuestContext(): vm.Context {
  // Null prototype: with a plain host object the guest global inherits the HOST Object.prototype and `globalThis.constructor.constructor` is host.
  return vm.createContext(Object.create(null));
}

/** Evaluates guest source in `context`. `omitImportHook` exists only so a test can prove the sweep turns red without the hook (the mutant). */
export function runGuest<T>(context: vm.Context, source: string, filename: string, omitImportHook = false): T {
  const options = omitImportHook ? { filename } : { filename, importModuleDynamically: importHook };
  return new vm.Script(source, options).runInContext(context) as T;
}

// ---- probes ------------------------------------------------------------------------------------------------------------------------------

// Guest-side probe: from each value of the holder (a GUEST object the host filled with plain property assignments), constructor.constructor must be
// the GUEST Function (typeof process === "undefined"). No host-realm array crosses into the guest.
export const ESCAPE_PROBE_SOURCE = `(function (holder) {
  const out = {};
  for (const name of Object.keys(holder)) {
    try { out[name] = String(holder[name].constructor.constructor("return typeof process")()); } catch (e) { out[name] = "threw: " + String(e); }
  }
  return JSON.stringify(out);
})`;

// Systematic sweep of constructs that make V8 or node create an error or rejection value, run entirely inside the guest. Every caught value (and a few
// plain values and callsite objects) must have a constructor.constructor that is the guest Function. The list is ENUMERATED, not exhaustive: it records
// what was tried. Cases marked mustThrow that do not throw, and import cases that resolve, count as failures. Genuine out-of-memory is not probed: V8
// aborts the process on a real heap OOM (not catchable), so only invalid-length allocation errors are covered.
export const SWEEP_PROBE_SOURCE = `(async function () {
  const out = { bad: [], checked: {}, mustThrowNotThrown: [], notThrown: [], unchecked: 0, absent: [] };
  const check = (name, v) => {
    if (v === null || v === undefined) { out.notThrown.push(name + " (nullish value)"); return; }
    try {
      const t = String(v.constructor.constructor("return typeof process")());
      out.checked[name] = (out.checked[name] || 0) + 1;
      if (t !== "undefined" && out.bad.length < 40) out.bad.push(name + ": " + t);
    } catch (x) {
      if (x instanceof RangeError) out.unchecked++;
      else if (out.bad.length < 40) out.bad.push(name + ": check threw " + String(x));
    }
  };
  const cases = [];
  const add = (name, thunk, mustThrow) => cases.push([name, thunk, mustThrow === true]);
  for (const spec of ["x", "node:fs", "fs", "data:text/javascript,export default 1", "./x.js", "https://example.invalid/x.js"]) {
    add("import(" + spec + ")", async () => { await import(spec); out.bad.push("import(" + spec + ") RESOLVED"); }, true);
  }
  add("eval(import)", async () => { await eval("import('x')"); out.bad.push("eval(import) RESOLVED"); }, true);
  add("Function(import)", async () => { await new Function("return import('node:fs')")(); out.bad.push("Function(import) RESOLVED"); }, true);
  add("indirect eval(import)", async () => { await (0, eval)("import('node:fs')"); out.bad.push("indirect eval(import) RESOLVED"); }, true);
  add("new Function(bad syntax)", () => new Function("}{"), true);
  add("new Function(import.meta)", () => new Function("return import.meta"), true);
  add("eval(bad syntax)", () => eval("}{"), true);
  add("RegExp(bad pattern)", () => new RegExp("("), true);
  add("RegExp(bad flags)", () => new RegExp("a", "zz"), true);
  add("invalid array length", () => new Array(2 ** 32), true);
  add("string repeat too long", () => "x".repeat(2 ** 30), true);
  add("ArrayBuffer invalid length", () => new ArrayBuffer(2 ** 53), true);
  add("typed array invalid length", () => new Uint8Array(2 ** 53), true);
  add("JSON.parse unclosed deep nesting", () => JSON.parse("[".repeat(1e6)), true);
  add("JSON.parse bad", () => JSON.parse("{"), true);
  add("JSON.stringify circular", () => { const o = {}; o.o = o; return JSON.stringify(o); }, true);
  add("JSON.stringify deep nesting", () => { let a = []; for (let i = 0; i < 1e6; i++) a = [a]; return JSON.stringify(a); });
  add("Intl.NumberFormat bad locale", () => new Intl.NumberFormat("xx-@@"), true);
  add("Intl.DateTimeFormat bad timeZone", () => new Intl.DateTimeFormat("en", { timeZone: "Nope/Zone" }), true);
  add("localeCompare bad locale", () => "a".localeCompare("b", "!!"), true);
  add("Date toISOString invalid", () => new Date(NaN).toISOString(), true);
  add("decodeURIComponent bad", () => decodeURIComponent("%"), true);
  add("BigInt(1.5)", () => BigInt(1.5), true);
  add("WeakRef(1)", () => new WeakRef(1), true);
  add("null property read", () => null.x, true);
  add("undeclared variable", () => undeclaredVariable, true);
  add("class extends null construct", () => new (class extends null {})(), true);
  add("defineProperty on frozen", () => Object.defineProperty(Object.freeze({}), "a", { value: 1 }), true);
  add("strict arguments.callee", () => (function () { "use strict"; return arguments.callee; })(), true);
  add("Symbol to string", () => "" + Symbol("s"), true);
  add("Reflect.ownKeys(1)", () => Reflect.ownKeys(1), true);
  add("Error.captureStackTrace(1)", () => Error.captureStackTrace(1), true);
  add("Proxy get trap throws", () => new Proxy({}, { get() { throw new Error("trap"); } }).x, true);
  add("revoked Proxy", () => { const r = Proxy.revocable({}, {}); r.revoke(); return r.proxy.x; }, true);
  add("Symbol.species throws", () => { const a = []; a.constructor = { [Symbol.species]: function () { throw new Error("species"); } }; return a.map((x) => x); }, true);
  add("Symbol.toPrimitive throws", () => +{ [Symbol.toPrimitive]() { throw new Error("prim"); } }, true);
  add("generator throw", () => { function* g() { yield 1; } const it = g(); it.next(); return it.throw(new Error("gen")); }, true);
  add("Promise.reject(primitive)", () => Promise.reject(1), true);
  add("thenable rejects", async () => { await { then(res, rej) { rej(new Error("thenable")); } }; }, true);
  add("thenable getter throws", async () => { await { get then() { throw new Error("getter"); } }; }, true);
  add("async iterator next throws", async () => { for await (const x of { [Symbol.asyncIterator]() { return { next() { throw new Error("ai"); } }; } }) { void x; } }, true);
  add("WebAssembly.compile bad bytes", () => WebAssembly.compile(new Uint8Array([0, 1, 2])), true);
  add("WebAssembly.Module bad bytes", () => new WebAssembly.Module(new Uint8Array([0, 1, 2])), true);
  add("WebAssembly.instantiate bad bytes", () => WebAssembly.instantiate(new Uint8Array([0, 1, 2])), true);
  add("Atomics.wait on non-shared", () => Atomics.wait(new Int32Array(4), 0, 0, 1), true);
  add("Atomics.wait times out", () => Atomics.wait(new Int32Array(new SharedArrayBuffer(8)), 0, 0, 1));
  add("deep recursion", () => { const r = () => r() + 1; return r(); }, true);
  for (const name of ["structuredClone", "MessageChannel", "BroadcastChannel", "queueMicrotask", "setImmediate", "process", "require", "Buffer", "URL"]) {
    if (typeof globalThis[name] === "undefined") out.absent.push(name);
  }
  if (typeof structuredClone === "function") add("structuredClone(function)", () => structuredClone(() => 1), true);
  if (typeof MessageChannel === "function") add("MessageChannel postMessage(function)", () => new MessageChannel().port1.postMessage(() => 1), true);
  for (const [name, thunk, mustThrow] of cases) {
    try {
      const r = thunk();
      if (r && typeof r.then === "function") {
        try { await r; if (mustThrow) out.mustThrowNotThrown.push(name); } catch (e) { check(name, e); }
      } else if (mustThrow) out.mustThrowNotThrown.push(name);
    } catch (e) { check(name, e); }
  }
  // Plain values and objects that could be host-realm: the global, this, and stack-trace callsites.
  check("globalThis", globalThis);
  check("Object.getPrototypeOf(globalThis)", Object.getPrototypeOf(globalThis));
  check("Function('return this')()", Function("return this")());
  const oldPrepare = Error.prepareStackTrace;
  try {
    Error.prepareStackTrace = (e, callsites) => callsites;
    const sites = new Error("callsites").stack;
    for (const site of Array.isArray(sites) ? sites : []) {
      check("callsite", site);
      for (const m of ["getThis", "getFunction", "getEvalOrigin", "getTypeName", "getMethodName", "getFileName"]) {
        let v; try { v = site[m](); } catch (e) { check("callsite." + m + " threw", e); continue; }
        if (v !== undefined && v !== null) check("callsite." + m, v);
      }
    }
    out.callsites = Array.isArray(sites) ? sites.length : -1;
  } finally { Error.prepareStackTrace = oldPrepare; }
  return JSON.stringify(out);
})`;

export interface SweepReport {
  bad: string[];
  checked: Record<string, number>;
  mustThrowNotThrown: string[];
  notThrown: string[];
  unchecked: number;
  absent: string[];
  callsites?: number;
}

/** Names that MUST have produced at least one checked caught value, or the sweep proved nothing about that route. */
export const SWEEP_REQUIRED = [
  "import(x)",
  "import(node:fs)",
  "import(fs)",
  "import(data:text/javascript,export default 1)",
  "import(./x.js)",
  "eval(import)",
  "Function(import)",
  "indirect eval(import)",
  "new Function(bad syntax)",
  "eval(bad syntax)",
  "RegExp(bad pattern)",
  "deep recursion",
  "WebAssembly.compile bad bytes",
  "Proxy get trap throws",
  "thenable rejects",
];

/** Why a sweep report is not acceptable; empty means every enumerated construct stayed in the guest realm. */
export function sweepFailures(report: SweepReport): string[] {
  const failures = report.bad.map((b) => `leak: ${b}`);
  for (const n of report.mustThrowNotThrown) failures.push(`did not throw as required: ${n}`);
  for (const n of SWEEP_REQUIRED) if ((report.checked[n] ?? 0) === 0) failures.push(`route not exercised: ${n}`);
  return failures;
}

export async function runSweep(context: vm.Context, omitImportHook = false): Promise<SweepReport> {
  const run = runGuest<() => Promise<string>>(context, SWEEP_PROBE_SOURCE, "sweep.js", omitImportHook);
  return JSON.parse(await run()) as SweepReport;
}

// Guest-side recursion probe. For each function: recurse (calling it at every level) until the stack is exhausted, catch at every frame, and check the
// realm of every caught error; the first entry overflows the stack with no call at all. `caught` must be > 0 for every entry or the probe proved
// nothing. `bad` must be empty.
export const RECURSION_PROBE_SOURCE = `(function (fns) {
  const out = { bad: [], caught: {}, unchecked: 0 };
  for (const [name, f] of [["(plain overflow)", () => {}], ...fns]) {
    // Catching at every frame, with calls to f both before and after the recursion, hits the call boundary near the stack limit at many depths.
    // The errors are only STORED while the stack is nearly full (an assignment, no call) and checked after the recursion has fully unwound.
    const errs = [];
    for (let k = 0; k < 5; k++) {
      const r = () => { try { f(); r(); f(); f(); } catch (e) { if (errs.length < 200) errs[errs.length] = e; } };
      r();
    }
    out.caught[name] = 0;
    for (const e of errs) {
      try {
        const t = String(e.constructor.constructor("return typeof process")());
        out.caught[name]++;
        if (t !== "undefined" && out.bad.length < 20) out.bad.push(name + ": " + t);
      } catch (x) {
        if (x instanceof RangeError) out.unchecked++;
        else if (out.bad.length < 20) out.bad.push(name + ": check threw " + String(x));
      }
    }
  }
  return JSON.stringify(out);
})`;
