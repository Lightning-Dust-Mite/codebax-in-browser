// Module worker: loads ty_wasm, answers definition/reference queries for each fixture project, reports timings.
// Column base: ty_wasm `Position` documents "One indexed column number (the nth character on the line)" (ty_wasm.d.ts), hence col + 1 below.
self.onmessage = async (e) => {
  try {
    await run(e);
  } catch (err) {
    self.postMessage({ error: String(err?.stack ?? err) });
  }
};
async function run(e) {
  const { jsUrl, wasmUrl, projects } = e.data;
  const t0 = performance.now();
  const mod = await import(jsUrl);
  const resp = await fetch(wasmUrl);
  const bytes = await resp.arrayBuffer();
  const tFetch = performance.now();
  const compiled = await WebAssembly.compile(bytes);
  const tCompile = performance.now();
  const out = await mod.default({ module_or_path: compiled });
  const tInit = performance.now();
  const results = {}, lat = [], timings = { fetch_ms: tFetch - t0, compile_ms: tCompile - tFetch, instantiate_ms: tInit - tCompile, wasm_bytes: bytes.byteLength };
  for (const [proj, p] of Object.entries(projects)) {
    const tw = performance.now();
    const ws = new mod.Workspace("/" + proj, mod.PositionEncoding.Utf32, {});
    const handles = {};
    for (const [path, text] of Object.entries(p.files)) if (path.endsWith(".py")) handles[path] = ws.openFile("/" + path, text);
    timings[`open_${proj}_ms`] = performance.now() - tw;
    const toStr = (l) => { const s = l.selection_range ?? l.full_range; return `${l.path.replace(/^\//, "")}:${s.start.line}:${s.start.column - 1}`; };
    for (const s of p.symbols) {
      const r = { definitions: {}, references: null };
      for (const o of s.occ) {
        const [f, ln, col] = o.split(/:(?=\d+:\d+$)/).flatMap((x, i) => (i ? x.split(":") : [x]));
        const q0 = performance.now();
        const links = ws.gotoDefinition(handles[f], new mod.Position(+ln, +col + 1));
        lat.push({ kind: "def", ms: performance.now() - q0, first: lat.length === 0 });
        r.definitions[o] = !links.length ? null : links.length > 1 ? "ambiguous" : toStr(links[0]);
      }
      const [f, ln, col] = s.def.split(/:(?=\d+:\d+$)/).flatMap((x, i) => (i ? x.split(":") : [x]));
      const q0 = performance.now();
      const refs = ws.gotoReferences(handles[f], new mod.Position(+ln, +col + 1));
      lat.push({ kind: "ref", ms: performance.now() - q0 });
      r.references = refs.map(toStr);
      results[s.id] = r;
    }
  }
  const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  const d = lat.filter((x) => x.kind === "def").map((x) => x.ms), rf = lat.filter((x) => x.kind === "ref").map((x) => x.ms);
  timings.first_query_ms = lat[0].ms;
  timings.def = { n: d.length, p50: pct(d, 0.5), p95: pct(d, 0.95), max: Math.max(...d) };
  timings.ref = { n: rf.length, p50: pct(rf, 0.5), p95: pct(rf, 0.95), max: Math.max(...rf) };
  timings.wasm_memory_bytes = out.memory.buffer.byteLength;
  self.postMessage({ results, timings, heap: performance.memory ? performance.memory.usedJSHeapSize : null });
}
