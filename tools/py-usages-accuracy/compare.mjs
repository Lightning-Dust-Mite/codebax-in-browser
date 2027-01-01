// Pure comparison library of the Python usages accuracy measurement (CIB-45). No I/O, no engine, no network: it takes the normalized
// ground truth (ground_truth.py: Jedi + an AST resolver) and the normalized extension answers (measure.mjs: the real shards, queried the
// way the panel queries them) and returns counts and ratios. Same vocabulary as tools/scorer: TP / FP / FN, precision = TP/(TP+FP),
// recall = TP/(TP+FN); a ratio with an empty denominator is null, never 1.
//
// Shapes (positions are the extension's: 1-based line, 0-based UTF-16 column):
//   gt  = { symbols: { [id]: { name, kind, path, line, start, sites: [[line, start], ...] } },
//           occurrences: [{ path, line, start, end, name, role, label, symbol: id|null, module: path|null }] }
//         label: agreed (both oracles name the symbol) | single (only Jedi) | ambiguous (oracles disagree) | external | unresolved
//   ext = { defs:   { "path:line:start": ["definition", path, line, start] | ["external"] | ["abstain"] },
//           usages: { [symbolId]: { state: "usages" | "none" | "partial" | "unknown", rows: [[path, line, start, end], ...] } } }
//         `state` is the panel's own usagesState(); a symbol absent from `usages` is one the extension has no reference shard entry for.

export const KINDS = ["function", "class", "method", "variable", "attribute", "imported name"];
export const POLICIES = ["agreed", "agreed+single"];

const STATE_CLASS = { usages: "complete", none: "complete", partial: "partial", unknown: "unknown" };

/** The panel's four states folded into the three this measurement reports; `usages` and `none` are the only complete claims. */
export function classifyState(raw) {
  const c = STATE_CLASS[raw];
  if (c === undefined) throw new RangeError(`unknown panel state: ${String(raw)}`);
  return c;
}

export const posKey = (path, line, start) => `${path}:${line}:${start}`;

export function ratio(n, d) {
  return d === 0 ? null : Math.round((n / d) * 10000) / 10000;
}

/** tests/, testing/, test_*.py, conftest.py -> tests; docs/, scripts/, examples/, setup.py, bench*.py -> other; the rest -> src. */
export function areaOf(path) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (/(^|\/)(tests?|testing)\//.test(path) || /^test_.*\.py$/.test(base) || base === "conftest.py") return "tests";
  if (/(^|\/)(docs?|scripts?|examples?)\//.test(path) || /^(setup|bench.*)\.py$/.test(base)) return "other";
  return "src";
}

/** JSON with sorted keys and two-space indent: byte-stable for equal content. */
export function stableStringify(value) {
  const sort = (v) => {
    if (Array.isArray(v)) return v.map(sort);
    if (v !== null && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, sort(v[k])]),
      );
    }
    return v;
  };
  return `${JSON.stringify(sort(value), null, 2)}\n`;
}

/** Replaces host-specific absolute paths: the home directory becomes <HOME>, temp roots become <TMP>. */
export function sanitize(text, { home }) {
  let out = text;
  if (home) out = out.split(home).join("<HOME>");
  return out
    .replace(/\/private\/tmp\/[^\s"',)]*/g, "<TMP>")
    .replace(/\/tmp\/[^\s"',)]*/g, "<TMP>")
    .replace(/\/var\/folders\/[^\s"',)]*/g, "<TMP>")
    .replace(/\/Users\/[^\s/"']+/g, "<HOME>")
    .replace(/\/home\/[^\s/"']+/g, "<HOME>");
}

/** Which bucket a ground-truth label falls into under a policy: gt (a reference we can score), unverified, ambiguous or none. */
export function labelRole(label, policy) {
  if (label === "agreed") return "gt";
  if (label === "single") return policy === "agreed+single" ? "gt" : "unverified";
  if (label === "ambiguous") return "ambiguous";
  return "none";
}

/** The population decision for one occurrence: { include: true, kind, symbol } or { include: false, reason }. */
export function classifyOccurrence(occ, symbols, policy) {
  const role = labelRole(occ.label, policy);
  if (occ.label === "external") return { include: false, reason: "external (builtin, stdlib or third party)" };
  if (occ.label === "unresolved") return { include: false, reason: "unresolved by both oracles" };
  if (role === "ambiguous") return { include: false, reason: "ambiguous (the two oracles disagree)" };
  if (role === "unverified") return { include: false, reason: "single oracle only (strict policy)" };
  if (occ.symbol === null || occ.symbol === undefined) return { include: false, reason: "module reference" };
  const sym = symbols[occ.symbol];
  if (sym === undefined) return { include: false, reason: "symbol missing from ground truth" };
  if (sym.kind === "param") return { include: false, reason: "parameter or keyword argument" };
  if (sym.kind === "local") return { include: false, reason: "local variable" };
  const kind = occ.role === "import" || occ.role === "import-as" ? "imported name" : sym.kind;
  if (!KINDS.includes(kind)) return { include: false, reason: `kind not measured (${kind})` };
  return { include: true, kind, symbol: occ.symbol };
}

const emptyDef = () => ({
  population: 0,
  answered: 0,
  correct: 0,
  wrong: 0,
  noAnswer: { abstain: 0, external: 0, notListed: 0 },
});
const emptyUse = () => ({ tp: 0, fp: 0, fn: 0 });
/** `o[k]`, created with `make()` on first use. */
const slot = (o, k, make) => {
  if (o[k] === undefined) o[k] = make();
  return o[k];
};
const bump = (o, k, n = 1) => {
  o[k] = (o[k] ?? 0) + n;
};
const bucket = (root, a, b) => {
  return slot(
    slot(root, a, () => ({})),
    b,
    emptyUse,
  );
};

function siteMapOf(symbols) {
  const map = new Map();
  for (const [id, s] of Object.entries(symbols)) {
    for (const [line, start] of s.sites) map.set(posKey(s.path, line, start), id);
  }
  return map;
}

/** Measures one subject file: definitions per tappable occurrence, usages per distinct ground-truth symbol. */
export function measureSubject({ subject, gt, ext, policy }) {
  if (!POLICIES.includes(policy)) throw new RangeError(`unknown policy: ${policy}`);
  const symbols = gt.symbols;
  const sites = siteMapOf(symbols);
  const occByKey = new Map(gt.occurrences.map((o) => [posKey(o.path, o.line, o.start), o]));
  const inFile = gt.occurrences.filter((o) => o.path === subject.file);

  // ---- population
  const excluded = {};
  const population = [];
  for (const o of inFile) {
    const c = classifyOccurrence(o, symbols, policy);
    if (c.include) population.push({ o, kind: c.kind, symbol: c.symbol });
    else bump(excluded, c.reason);
  }

  // ---- definitions
  const def = { overall: emptyDef(), byKind: {}, byRole: {} };
  const examples = { definitionWrong: [], definitionMissed: [], usageFp: [], usageFn: [] };
  const push = (list, text) => {
    if (list.length < 5) list.push(text);
  };
  const populationKeys = new Set();
  for (const { o, kind, symbol } of population) {
    populationKeys.add(posKey(o.path, o.line, o.start));
    const a = ext.defs[posKey(o.path, o.line, o.start)];
    const groups = [def.overall, slot(def.byKind, kind, emptyDef), slot(def.byRole, o.role, emptyDef)];
    for (const g of groups) g.population++;
    const where = `${o.path}:${o.line}:${o.start + 1} ${o.name}`;
    if (a === undefined) {
      for (const g of groups) g.noAnswer.notListed++;
      push(examples.definitionMissed, `${where} (${kind}): occurrence not listed by the extension`);
    } else if (a[0] !== "definition") {
      for (const g of groups) g.noAnswer[a[0]]++;
      push(examples.definitionMissed, `${where} (${kind}): extension says ${a[0]}`);
    } else {
      const landed = sites.get(posKey(a[1], a[2], a[3]));
      for (const g of groups) g.answered++;
      if (landed === symbol) for (const g of groups) g.correct++;
      else {
        for (const g of groups) g.wrong++;
        push(
          examples.definitionWrong,
          `${where} (${kind}): extension -> ${a[1]}:${a[2]}:${a[3] + 1}, ground truth ${symbol}`,
        );
      }
    }
  }
  // answers for tokens outside the population: reported, not scored
  const outside = { count: 0, byReason: {} };
  for (const o of inFile) {
    if (populationKeys.has(posKey(o.path, o.line, o.start))) continue;
    const a = ext.defs[posKey(o.path, o.line, o.start)];
    if (a !== undefined && a[0] === "definition") {
      const c = classifyOccurrence(o, symbols, policy);
      if (!c.include && (c.reason.startsWith("external") || c.reason.startsWith("unresolved"))) {
        outside.count++;
        bump(outside.byReason, c.reason);
      }
    }
  }
  const extOnly = Object.keys(ext.defs).filter((k) => k.startsWith(`${subject.file}:`) && !occByKey.has(k)).length;

  // ---- usages
  const refsBySymbol = new Map();
  for (const o of gt.occurrences) {
    if (labelRole(o.label, policy) !== "gt" || !o.symbol) continue;
    const s = symbols[o.symbol];
    if (s === undefined || (o.path === s.path && o.line === s.line && o.start === s.start)) continue; // the declaration itself
    if (!refsBySymbol.has(o.symbol)) refsBySymbol.set(o.symbol, []);
    refsBySymbol.get(o.symbol).push(o);
  }
  const symbolIds = [...new Set(population.map((p) => p.symbol))].sort();
  const use = {
    symbols: symbolIds.length,
    overall: emptyUse(),
    byKind: {},
    bySplit: {},
    states: { complete: 0, partial: 0, unknown: 0 },
    rawStates: { usages: 0, none: 0, partial: 0, unknown: 0 },
    noExtensionEntry: 0,
    excludedRows: { ambiguous: 0, unverified: 0 },
    fpByReason: {},
    fnByCause: {},
    complete: { symbols: 0, withMissing: 0, withWrong: 0 },
    critical: [],
    perSymbol: [],
  };
  for (const id of symbolIds) {
    const sym = symbols[id];
    const entry = ext.usages[id];
    const raw = entry === undefined ? "unknown" : entry.state;
    if (entry === undefined) use.noExtensionEntry++;
    const state = classifyState(raw);
    use.states[state]++;
    bump(use.rawStates, raw);
    const rows = new Map((entry?.rows ?? []).map((r) => [posKey(r[0], r[1], r[2]), r]));
    const refs = refsBySymbol.get(id) ?? [];
    const refKeys = new Set(refs.map((o) => posKey(o.path, o.line, o.start)));
    let tp = 0;
    let fp = 0;
    let fn = 0;
    const area = (path) => ({ sameFile: path === sym.path ? "sameFile" : "crossFile", area: areaOf(path) });
    const count = (ev, path) => {
      const a = area(path);
      for (const b of [
        use.overall,
        slot(use.byKind, sym.kind, emptyUse),
        bucket(use.bySplit, "file", a.sameFile),
        bucket(use.bySplit, "area", a.area),
      ]) {
        b[ev]++;
      }
    };
    for (const [k, r] of rows) {
      const o = occByKey.get(k);
      if (o !== undefined && labelRole(o.label, policy) === "ambiguous") {
        use.excludedRows.ambiguous++;
        continue;
      }
      if (o !== undefined && labelRole(o.label, policy) === "unverified") {
        use.excludedRows.unverified++;
        continue;
      }
      if (o !== undefined && o.symbol === id && labelRole(o.label, policy) === "gt" && refKeys.has(k)) {
        tp++;
        count("tp", r[0]);
        continue;
      }
      let reason;
      if (o === undefined) reason = "no identifier at this position in ground truth";
      else if (o.path === sym.path && o.line === sym.line && o.start === sym.start) reason = "the declaration itself";
      else if (o.label === "external") reason = "ground truth: outside the snapshot";
      else if (o.label === "unresolved") reason = "ground truth: unresolved";
      else if (o.symbol === null || o.symbol === undefined) reason = "ground truth: module reference";
      else reason = "ground truth: a different symbol";
      fp++;
      bump(use.fpByReason, reason);
      count("fp", r[0]);
      push(examples.usageFp, `${id}: ${r[0]}:${r[1]}:${r[2] + 1} (${reason})`);
    }
    for (const o of refs) {
      const k = posKey(o.path, o.line, o.start);
      if (rows.has(k)) continue;
      fn++;
      const a = ext.defs[k];
      let cause;
      if (a === undefined) cause = "occurrence not listed by the extension";
      else if (a[0] !== "definition") cause = `extension answer is ${a[0]}`;
      else {
        const landed = sites.get(posKey(a[1], a[2], a[3]));
        if (landed === undefined) cause = "extension target is not a ground-truth binding site";
        else if (landed !== id) cause = "extension resolves it to a different symbol";
        else cause = entry === undefined ? "symbol has no reference entry" : "definition is right, usage row missing";
      }
      bump(use.fnByCause, cause);
      count("fn", o.path);
      push(examples.usageFn, `${id}: ${o.path}:${o.line}:${o.start + 1} (${cause})`);
    }
    if (state === "complete") {
      use.complete.symbols++;
      if (fn > 0) use.complete.withMissing++;
      if (fp > 0) use.complete.withWrong++;
      if (fn > 0 || fp > 0) use.critical.push({ symbol: id, state: raw, tp, fp, fn });
    }
    use.perSymbol.push({ symbol: id, kind: sym.kind, state: raw, rows: rows.size, refs: refs.length, tp, fp, fn });
  }
  return {
    subject,
    policy,
    occurrences: { total: inFile.length, population: population.length, excluded, extensionOnly: extOnly },
    definitions: def,
    outsidePopulationAnswers: outside,
    usages: use,
    examples,
  };
}

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function deepSum(items) {
  const first = items.find((x) => x !== undefined);
  if (typeof first === "number") return items.reduce((a, b) => a + (b ?? 0), 0);
  if (Array.isArray(first)) return items.flatMap((x) => x ?? []);
  if (isPlain(first)) {
    const keys = [...new Set(items.flatMap((x) => (isPlain(x) ? Object.keys(x) : [])))].sort();
    return Object.fromEntries(keys.map((k) => [k, deepSum(items.map((x) => x?.[k]))]));
  }
  return first;
}

/** Sums subject results (counts add, lists concatenate; `perSymbol` and `examples` stay per subject). */
export function aggregate(results) {
  const strip = (r) => ({
    occurrences: {
      total: r.occurrences.total,
      population: r.occurrences.population,
      excluded: r.occurrences.excluded,
      extensionOnly: r.occurrences.extensionOnly,
    },
    definitions: r.definitions,
    outsidePopulationAnswers: r.outsidePopulationAnswers,
    usages: { ...r.usages, perSymbol: [] },
  });
  return deepSum(results.map(strip));
}

/** Adds precision and recall wherever a node carries counts (tp/fp/fn, or population/answered/correct). Pure: returns a copy. */
export function withRatios(node) {
  if (Array.isArray(node)) return node.map(withRatios);
  if (!isPlain(node)) return node;
  const out = Object.fromEntries(Object.entries(node).map(([k, v]) => [k, withRatios(v)]));
  if (typeof node.tp === "number" && typeof node.fp === "number" && typeof node.fn === "number") {
    out.precision = ratio(node.tp, node.tp + node.fp);
    out.recall = ratio(node.tp, node.tp + node.fn);
  }
  if (typeof node.population === "number" && typeof node.answered === "number" && typeof node.correct === "number") {
    out.precision = ratio(node.correct, node.answered);
    out.recall = ratio(node.correct, node.population);
  }
  return out;
}

/** The report object: meta passes through, every subject and the overall row get ratios. */
export function buildReport({ meta, results }) {
  const byPolicy = {};
  for (const policy of POLICIES) {
    const rs = results.filter((r) => r.policy === policy);
    byPolicy[policy] = { subjects: rs.map(withRatios), overall: withRatios(aggregate(rs)) };
  }
  return { meta, policies: byPolicy };
}
