// Pure, deterministic token selection for the V1 headed harness (CIB-19). No I/O besides node:crypto hashing.
// Rule (TOKEN_RULE_ID): a candidate is an identifier defined exactly once in the file (python def/class; ts function/class/interface/type/enum/const/let),
// length >= 4, with at least one USAGE line (word-boundary match, not the definition line, not a comment-only line, <= 100 chars, >= 5 lines
// from the definition). Candidates are ranked by sha256("<sha>:<path>:<name>") ascending; the first `count` win. Each winner's usage line is the one
// with the smallest sha256("<sha>:<path>:<name>:<line>"). Same inputs always give the same tokens; nothing is random.
import { createHash } from "node:crypto";

export const TOKEN_RULE_ID = "v1h-token-rule-1";
const PY_DEF = /^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/;
const TS_DEF =
  /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let)\s+([A-Za-z_$][\w$]*)/;
const COMMENT_ONLY = /^\s*(?:#|\/\/|\*|\/\*)/;

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export function extractDefs(lang, source) {
  const re = lang === "python" ? PY_DEF : lang === "typescript" ? TS_DEF : null;
  if (!re) throw new RangeError(`unsupported lang ${lang}`);
  const defs = new Map();
  source.split("\n").forEach((line, i) => {
    const m = line.match(re);
    if (m) defs.set(m[1], [...(defs.get(m[1]) ?? []), i + 1]);
  });
  return defs;
}

export function uniqueDefs(lang, source) {
  const out = {};
  for (const [name, lines] of extractDefs(lang, source)) if (lines.length === 1) out[name] = lines[0];
  return out;
}

const escapeRe = (s) => s.replace(/[$.*+?^()[\]{}|\\]/g, "\\$&");

export function usageLines(name, defLine, lines) {
  const re = new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w$])`);
  const out = [];
  lines.forEach((text, i) => {
    const n = i + 1;
    if (n === defLine || Math.abs(n - defLine) < 5 || text.length > 100 || COMMENT_ONLY.test(text)) return;
    if (re.test(text)) out.push(n);
  });
  return out;
}

export function selectTokens({ lang, source, sha, path, count }) {
  const lines = source.split("\n");
  const defs = uniqueDefs(lang, source);
  const ranked = [];
  for (const [name, defLine] of Object.entries(defs)) {
    if (name.length < 4) continue;
    const usages = usageLines(name, defLine, lines);
    if (usages.length) ranked.push({ name, defLine, usages, rank: sha256(`${sha}:${path}:${name}`) });
  }
  ranked.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  return ranked.slice(0, count).map((c) => {
    const usageLine = [...c.usages].sort((a, b) => {
      const ka = sha256(`${sha}:${path}:${c.name}:${a}`), kb = sha256(`${sha}:${path}:${c.name}:${b}`);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    })[0];
    return { word: c.name, defLine: c.defLine, usageLine, rule: TOKEN_RULE_ID, rank: c.rank };
  });
}

export function buildShardPayload({ repo, sha, path, lang, source, minEntries = 1500 }) {
  const defs = uniqueDefs(lang, source);
  const realEntries = Object.keys(defs).length;
  for (let i = 0; Object.keys(defs).length < minEntries; i++) defs[`pad_symbol_${i}`] = (i % 900) + 1; // realistic KB-scale shard, as in run_v1.mjs
  return { payload: { v: 1, repo, sha, path, defs }, real_entries: realEntries, entries: Object.keys(defs).length };
}

const BLOB = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/([0-9a-f]{40})\/(.+)$/;
export function blobUrl(f) { return `https://github.com/${f.repo}/blob/${f.sha}/${f.path}`; }

// Returns a list of problems (empty = valid).
export function validateTargets(t) {
  const errs = [];
  if (!t || !Array.isArray(t.files)) return ["files missing"];
  const ids = new Set();
  for (const f of t.files) {
    if (!/^[a-z0-9-]+$/.test(f.id ?? "")) errs.push(`bad id ${f.id}`);
    if (ids.has(f.id)) errs.push(`duplicate id ${f.id}`);
    ids.add(f.id);
    if (!["python", "typescript"].includes(f.lang)) errs.push(`${f.id}: lang`);
    if (!/^[0-9a-f]{40}$/.test(f.sha ?? "")) errs.push(`${f.id}: sha must be 40 hex`);
    if (!BLOB.test(blobUrl(f))) errs.push(`${f.id}: not a github.com blob url`);
  }
  if (t.files.length < 6) errs.push("need >= 6 files");
  const langs = new Set(t.files.map((f) => f.lang));
  if (!(langs.has("python") && langs.has("typescript"))) errs.push("need python and typescript");
  for (const p of t.soft_nav_pairs ?? []) {
    const a = t.files.find((f) => f.id === p.from), b = t.files.find((f) => f.id === p.to);
    if (!a || !b) errs.push(`soft pair unknown id ${p.from}->${p.to}`);
    else if (a.repo !== b.repo || a.sha !== b.sha) errs.push(`soft pair ${p.from}->${p.to} must share repo and sha`);
    else if (a.path === b.path) errs.push(`soft pair ${p.from}->${p.to} same path`);
  }
  if (!(t.soft_nav_pairs ?? []).length) errs.push("need >= 1 soft_nav_pair");
  for (const c of t.stale_controls ?? []) {
    const f = t.files.find((x) => x.id === c.file);
    if (!f) errs.push(`stale control ${c.id}: unknown file`);
    else if (!/^[0-9a-f]{40}$/.test(c.stale_sha ?? "") || c.stale_sha === f.sha) errs.push(`stale control ${c.id}: stale_sha must be a different 40-hex sha`);
    if (!["absent", "poisoned"].includes(c.mode)) errs.push(`stale control ${c.id}: mode`);
    if (c.expect !== "REFUSED") errs.push(`stale control ${c.id}: expect must be REFUSED`);
  }
  if (!(t.stale_controls ?? []).length) errs.push("need >= 1 stale control");
  return errs;
}

// Non-headline probe tokens (case aux_*): one multi-candidate name (defined 2+ times; the shard holds unique definitions only, so the lookup has no
// single answer) and one imported name (no definition in the file). Expected outcome for both: MISS (not ANSWERED, not wrong). Deterministic like selectTokens.
const PY_IMPORT = /^\s*(?:from\s+[\w.]+\s+import\s+([\w\s,()*]+)|import\s+([\w.,\s]+))/;
const TS_IMPORT = /^\s*import\s+(?:type\s+)?(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\})?/;
export function importedNames(lang, source) {
  const names = new Set();
  for (const line of source.split("\n")) {
    if (lang === "python") {
      const m = line.match(PY_IMPORT);
      if (m) for (const n of (m[1] ?? m[2]).split(",")) { const w = n.trim().split(/\s+as\s+/).pop().replace(/[()]/g, "").trim(); if (/^[A-Za-z_]\w*$/.test(w)) names.add(w); }
    } else {
      const m = line.match(TS_IMPORT);
      if (m && /\bfrom\b/.test(line)) {
        if (m[1]) names.add(m[1]);
        for (const n of (m[2] ?? "").split(",")) { const w = n.trim().split(/\s+as\s+/).pop().replace(/^type\s+/, "").trim(); if (/^[A-Za-z_$][\w$]*$/.test(w)) names.add(w); }
      }
    }
  }
  return names;
}

export function selectAuxTokens({ lang, source, sha, path }) {
  const lines = source.split("\n");
  const all = extractDefs(lang, source);
  const defLinesOf = new Set([...all.values()].flat());
  const pick = (cands, tag) => {
    const ranked = cands.map((c) => ({ ...c, rank: sha256(`${sha}:${path}:${tag}:${c.name}`) })).sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
    const c = ranked[0];
    if (!c) return null;
    const usageLine = [...c.usages].sort((x, y) => { const kx = sha256(`${sha}:${path}:${tag}:${c.name}:${x}`), ky = sha256(`${sha}:${path}:${tag}:${c.name}:${y}`); return kx < ky ? -1 : kx > ky ? 1 : 0; })[0];
    return { word: c.name, defLine: null, usageLine, rule: TOKEN_RULE_ID, rank: c.rank, expect: "MISS", aux: tag };
  };
  const multi = [], imported = [];
  for (const [name, defs] of all) {
    if (defs.length < 2 || name.length < 4) continue;
    const usages = usageLines(name, defs[0], lines).filter((n) => !defLinesOf.has(n));
    if (usages.length) multi.push({ name, usages });
  }
  for (const name of importedNames(lang, source)) {
    if (name.length < 4 || all.has(name)) continue;
    const usages = usageLines(name, -100, lines).filter((n) => !PY_IMPORT.test(lines[n - 1]) && !/^\s*import\b/.test(lines[n - 1]));
    if (usages.length) imported.push({ name, usages });
  }
  return [pick(multi, "aux_multi_candidate"), pick(imported, "aux_no_definition")].filter(Boolean);
}

// Click order for one page load: the starting token rotates with the visit so the cold (first) click of successive visits covers every token.
export function rotateTokens(tokens, visit) {
  const k = (visit - 1) % tokens.length;
  return [...tokens.slice(k), ...tokens.slice(0, k)];
}
