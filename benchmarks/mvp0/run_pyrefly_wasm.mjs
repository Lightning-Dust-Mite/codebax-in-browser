// usage: node run_pyrefly_wasm.mjs <queries.json> <pyrefly_wasm.js> <module.wasm> <out results.json>
// Stock pyrefly_wasm sandbox API has gotoDefinition but NO find-references; references are reported as null (unsupported).
import fs from "node:fs"; import { pathToFileURL } from "node:url";
const [qfile, js, wasm, out] = process.argv.slice(2);
const projects = JSON.parse(fs.readFileSync(qfile, "utf8"));
const b = await import(pathToFileURL(js).href);
let t = performance.now(); await b.default(fs.readFileSync(wasm)); const initMs = performance.now() - t;
const results = {}, lat = []; let sample;
for (const [proj, p] of Object.entries(projects)) {
  const st = new b.State("3.12");
  const files = Object.fromEntries(Object.entries(p.files).filter(([f]) => f.endsWith(".py")).map(([f, c]) => [f.slice(proj.length + 1), c]));
  st.updateSandboxFiles(files, true);
  for (const s of p.symbols) {
    const r = { definitions: {}, references: null };
    for (const o of s.occ) {
      const [f, l, c] = o.split(/:(?=\d+:\d+$)/).flatMap((x, i) => (i ? x.split(":") : [x]));
      st.setActiveFile(f.slice(proj.length + 1));
      const q0 = performance.now(); const d = st.gotoDefinition(+l, +c + 1, false); lat.push(performance.now() - q0);
      sample ??= d;
      const arr = Array.isArray(d) ? d : d ? [d] : [];
      r.definitions[o] = !arr.length ? null : arr.length > 1 ? "ambiguous" : (() => { const x = arr[0]; const rng = x.range ?? x; const file = x.filename ?? x.path ?? x.uri ?? ""; return `${proj}/${file}:${(rng.startLineNumber ?? rng.start?.line ?? rng.line)}:${(rng.startColumn ?? rng.start?.column ?? rng.column) - 1}`; })();
    }
    results[s.id] = r;
  }
  st.free();
}
lat.sort((a, c) => a - c);
fs.writeFileSync(out, JSON.stringify(results, null, 1));
console.log(JSON.stringify({ initMs, defN: lat.length, p50: lat[Math.floor(lat.length / 2)], p95: lat[Math.floor(lat.length * 0.95)], max: lat.at(-1), sample }));
