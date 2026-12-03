// Guest-side probe sources shared by node-smoke-child.ts and its unit test. No imports: the child runs under node --permission and may read only
// itself and this file.

// Guest-side probe: from each named value, constructor.constructor must be the GUEST Function (typeof process === "undefined").
export const ESCAPE_PROBE_SOURCE = `(function (values) {
  const out = {};
  for (const [name, v] of values) {
    try { out[name] = String(v.constructor.constructor("return typeof process")()); } catch (e) { out[name] = "threw: " + String(e); }
  }
  return JSON.stringify(out);
})`;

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
