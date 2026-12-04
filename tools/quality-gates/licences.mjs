import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Dependency licence gate (CIB-38). Offline and deterministic: it compares three committed inputs and never reads the network
// or node_modules.
//   pnpm-lock.yaml               which package@version pairs are resolved, with their tarball integrity
//   licence-snapshot.json        the licence each of those versions declares, bound to the lockfile integrity
//   licence-allowlist.json       the licences (and package exceptions) a human has accepted, each with a rationale
// Anything missing, unknown, unparseable or not allowlisted FAILS; nothing is ever allowed automatically. The snapshot is
// produced by `node tools/quality-gates/licence-refresh.mjs` (network, manual); its declared-licence claims are the registry's
// copy of each version's package.json `license` field and are NOT compared with tarball contents.

/** Packages of every `packages:` section of a pnpm lockfile (it may hold several YAML documents): `name@version` -> integrity|null. */
export function parseLockfile(text) {
  const out = new Map();
  let inPackages = false;
  let key = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^[^\s#-]/.test(line)) {
      inPackages = line.startsWith("packages:");
      key = null;
      continue;
    }
    if (line.startsWith("---")) {
      inPackages = false;
      key = null;
      continue;
    }
    if (!inPackages) continue;
    const k = /^ {2}(?:'([^']+)'|"([^"]+)"|([^\s'"#][^:]*)):\s*$/.exec(line);
    if (k) {
      key = k[1] ?? k[2] ?? k[3] ?? null;
      if (key !== null && !out.has(key)) out.set(key, null);
      continue;
    }
    const r = /^ {4}resolution:\s*\{(.*)\}\s*$/.exec(line);
    if (r && key !== null) {
      const i = /integrity:\s*([^\s,}]+)/.exec(r[1] ?? "");
      if (i) out.set(key, i[1] ?? null);
    }
  }
  return out;
}

/** Tokens of an SPDX expression, or null when it contains anything but identifiers, AND, OR and parentheses. */
function tokenize(expr) {
  const tokens = expr.match(/\(|\)|[^\s()]+/g);
  if (tokens === null) return null;
  return tokens.every((t) => /^(?:\(|\)|[A-Za-z0-9.+-]+)$/.test(t)) ? tokens : null;
}

/**
 * Evaluates an SPDX expression against a Set of allowed identifiers. Supports identifiers, `AND`, `OR` and parentheses
 * (`AND` binds tighter). `WITH`, lower-case operators and anything else are rejected, so an expression the parser does not
 * understand fails the gate instead of passing. Returns `{ ok, reason }`.
 */
export function evaluateExpression(expr, allowed) {
  if (typeof expr !== "string" || expr.trim() === "") return { ok: false, reason: "missing licence" };
  const tokens = tokenize(expr);
  if (tokens === null) return { ok: false, reason: `unparseable licence "${expr}"` };
  let pos = 0;
  const unsupported = [];
  const parseOr = () => {
    let v = parseAnd();
    while (tokens[pos] === "OR") {
      pos++;
      const r = parseAnd();
      v = v || r;
    }
    return v;
  };
  const parseAnd = () => {
    let v = parseAtom();
    while (tokens[pos] === "AND") {
      pos++;
      const r = parseAtom();
      v = v && r;
    }
    return v;
  };
  const parseAtom = () => {
    const t = tokens[pos++];
    if (t === undefined) throw new Error("unexpected end");
    if (t === "(") {
      const v = parseOr();
      if (tokens[pos++] !== ")") throw new Error("missing )");
      return v;
    }
    if (t === ")" || t === "AND" || t === "OR") throw new Error(`unexpected ${t}`);
    if (!allowed.has(t)) unsupported.push(t);
    return allowed.has(t);
  };
  try {
    const ok = parseOr();
    if (pos !== tokens.length) return { ok: false, reason: `unparseable licence "${expr}"` };
    return ok
      ? { ok: true, reason: "" }
      : { ok: false, reason: `licence "${expr}" not allowlisted (${[...new Set(unsupported)].join(", ")})` };
  } catch {
    return { ok: false, reason: `unparseable licence "${expr}"` };
  }
}

const stripPeers = (v) => v.replace(/\(.*$/, "");
const unquote = (v) => v.replace(/^(['"])(.*)\1$/, "$2");

/**
 * `name@version` of every package reachable from a production path of a pnpm lockfile: the `dependencies` and
 * `optionalDependencies` of each importer (workspace package), followed through the `snapshots:` graph. `devDependencies` of
 * importers are the only roots left out. Peer-suffixes are dropped, so the keys match parseLockfile's. This is the lockfile's
 * claim about what an install of production dependencies would contain; it says nothing about what a bundler copies into an
 * artifact.
 */
export function productionClosure(text) {
  const roots = [];
  const edges = new Map();
  let doc = "";
  let section = "";
  let importerRoot = false; // inside dependencies/optionalDependencies of an importer
  let pending = null; // importer dependency name waiting for its `version:`
  let snap = null;
  let inEdges = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("---")) {
      section = "";
      continue;
    }
    if (/^[^\s#-]/.test(line)) {
      doc = line.replace(/:.*$/, "");
      section = doc;
      importerRoot = false;
      snap = null;
      continue;
    }
    if (section === "importers") {
      if (/^ {4}(dependencies|optionalDependencies):\s*$/.test(line)) importerRoot = true;
      else if (/^ {4}\S/.test(line) || /^ {2}\S/.test(line)) importerRoot = false;
      const n = /^ {6}(\S[^:]*):\s*$/.exec(line);
      if (importerRoot && n) pending = unquote(n[1] ?? "");
      const v = /^ {8}version:\s*(\S+)\s*$/.exec(line);
      if (importerRoot && v && pending !== null) roots.push(`${pending}@${stripPeers(unquote(v[1] ?? ""))}`);
    } else if (section === "snapshots") {
      const k = /^ {2}(?:'([^']+)'|"([^"]+)"|([^\s'"#][^:]*)):\s*(?:\{\})?\s*$/.exec(line);
      if (k) {
        const raw = stripPeers(k[1] ?? k[2] ?? k[3] ?? "");
        snap = raw;
        if (!edges.has(snap)) edges.set(snap, []);
        inEdges = false;
        continue;
      }
      if (/^ {4}(dependencies|optionalDependencies):\s*$/.test(line)) inEdges = true;
      else if (/^ {4}\S/.test(line)) inEdges = false;
      const d = /^ {6}(?:'([^']+)'|"([^"]+)"|([^\s'"#][^:]*)):\s*(\S.*)$/.exec(line);
      if (inEdges && d && snap !== null)
        edges.get(snap)?.push(`${d[1] ?? d[2] ?? d[3]}@${stripPeers(unquote((d[4] ?? "").trim()))}`);
    }
  }
  const seen = new Set();
  const stack = [...roots];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === undefined || seen.has(cur)) continue;
    seen.add(cur);
    stack.push(...(edges.get(cur) ?? []));
  }
  return seen;
}

/** Problems with the shape of the allowlist (every entry needs a non-empty rationale). */
export function validateAllowlist(allow) {
  const problems = [];
  const nonEmpty = (v) => typeof v === "string" && v.trim() !== "";
  if (typeof allow !== "object" || allow === null) return ["allowlist is not an object"];
  const seen = new Set();
  for (const e of allow.licences ?? []) {
    if (!nonEmpty(e?.id)) problems.push("licence entry without id");
    else if (seen.has(e.id)) problems.push(`duplicate licence entry ${e.id}`);
    else seen.add(e.id);
    if (!nonEmpty(e?.rationale)) problems.push(`licence ${e?.id ?? "?"}: rationale is required`);
  }
  const pk = new Set();
  for (const e of allow.packages ?? []) {
    const id = `${e?.name}@${e?.version}`;
    if (!nonEmpty(e?.name) || !nonEmpty(e?.version) || !nonEmpty(e?.licence))
      problems.push(`package entry ${id}: name, version and licence are required`);
    if (!nonEmpty(e?.rationale)) problems.push(`package entry ${id}: rationale is required`);
    if (e?.scope !== "build-time-only")
      problems.push(
        `package entry ${id}: scope is required and must be "build-time-only" (got ${JSON.stringify(e?.scope)})`,
      );
    if (pk.has(id)) problems.push(`duplicate package entry ${id}`);
    pk.add(id);
  }
  if (!Array.isArray(allow.licences)) problems.push("allowlist.licences must be an array");
  return problems;
}

/**
 * Problems of the whole check, and the allowlist entries nothing used (stale). `lock` is a parseLockfile map, `snapshot` is
 * `{ packages: { "name@ver": { licence, integrity } } }`, `allow` is the allowlist document, `production` is a
 * productionClosure set. A package exception with `scope: "build-time-only"` fails when its package is in that set.
 */
export function check(lock, snapshot, allow, production = new Set()) {
  const problems = validateAllowlist(allow);
  const snap = snapshot?.packages ?? {};
  const allowedIds = new Set((allow?.licences ?? []).map((e) => e.id));
  const exceptions = new Map((allow?.packages ?? []).map((e) => [`${e.name}@${e.version}`, e]));
  const usedLicences = new Set();
  const usedPackages = new Set();
  for (const [pkg, integrity] of [...lock].sort(([a], [b]) => a.localeCompare(b))) {
    const s = snap[pkg];
    if (integrity === null) {
      problems.push(`${pkg}: no integrity in the lockfile (git/tarball/directory source); a human must review it`);
      continue;
    }
    if (s === undefined) {
      problems.push(`${pkg}: no entry in licence-snapshot.json (run licence-refresh.mjs and review the diff)`);
      continue;
    }
    if (s.integrity !== integrity) {
      problems.push(`${pkg}: snapshot integrity differs from the lockfile (stale snapshot)`);
      continue;
    }
    const ex = exceptions.get(pkg);
    if (ex !== undefined && ex.licence === s.licence) {
      usedPackages.add(ex);
      if (ex.scope === "build-time-only" && production.has(pkg))
        problems.push(`${pkg}: exception is build-time-only but the package is reachable from a production dependency`);
      continue;
    }
    if (ex !== undefined) {
      problems.push(
        `${pkg}: package exception covers licence "${ex.licence}" but the snapshot declares "${s.licence}"`,
      );
      continue;
    }
    const r = evaluateExpression(s.licence, allowedIds);
    if (r.ok) {
      for (const t of tokenize(s.licence) ?? []) if (allowedIds.has(t)) usedLicences.add(t);
    } else problems.push(`${pkg}: ${r.reason}`);
  }
  for (const pkg of Object.keys(snap))
    if (!lock.has(pkg)) problems.push(`${pkg}: snapshot entry has no lockfile package (stale snapshot)`);
  const stale = [
    ...[...allowedIds].filter((id) => !usedLicences.has(id)).map((id) => `licence ${id}`),
    ...[...exceptions.values()].filter((e) => !usedPackages.has(e)).map((e) => `package ${e.name}@${e.version}`),
  ];
  return { problems, stale };
}

export function loadJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Runs the gate on a repository root; returns `{ problems, stale, count }`. */
export function checkRepo(root) {
  const text = readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8");
  const lock = parseLockfile(text);
  const gates = path.join(root, "tools/quality-gates");
  const r = check(
    lock,
    loadJson(path.join(gates, "licence-snapshot.json")),
    loadJson(path.join(gates, "licence-allowlist.json")),
    productionClosure(text),
  );
  return { ...r, count: lock.size };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const { problems, stale, count } = checkRepo(root);
  for (const p of problems) console.error(`FAIL ${p}`);
  for (const s of stale) console.error(`FAIL unused allowlist entry: ${s}`);
  if (problems.length > 0 || stale.length > 0) process.exit(1);
  console.log(`licence gate: ${count} lockfile packages, all declared licences allowlisted`);
}
