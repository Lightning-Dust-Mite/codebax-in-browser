// Pure pieces of the overlay Node smoke (CIB-29), split out so they can be unit-tested without running the untrusted bundle.
import fs from "node:fs";
import path from "node:path";
import { realish, within } from "./args.ts";

export interface LabelLoc {
  file: string;
  line: number;
  token: string;
  nth: number;
}
export interface LabelSymbol {
  id: string;
  def: LabelLoc;
  refs: LabelLoc[];
  alias_refs?: LabelLoc[];
}
export interface Query {
  id: string;
  at: LabelLoc;
  /** 0-based column of the labelled token (same word-boundary rule as tools/scorer/score.py resolve()). */
  col: number;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Column of the `nth` whole-word occurrence of `loc.token` on its line; throws when the label does not resolve. */
export function labelColumn(files: Readonly<Record<string, string>>, loc: LabelLoc): number {
  const text = (files[loc.file] ?? "").split("\n")[loc.line - 1] ?? "";
  const re = new RegExp(`(?<![\\w$])${escapeRe(loc.token)}(?![\\w$])`, "g");
  const hit = [...text.matchAll(re)][loc.nth];
  if (!hit) throw new Error(`label does not resolve: ${JSON.stringify(loc)}`);
  return hit.index;
}

const sites = (s: LabelSymbol): LabelLoc[] => [s.def, ...s.refs, ...(s.alias_refs ?? [])];

/** One query per distinct labelled position (definition, references and alias references of every symbol). */
export function buildQueries(symbols: readonly LabelSymbol[], files: Readonly<Record<string, string>>): Query[] {
  const seen = new Set<string>();
  const out: Query[] = [];
  for (const s of symbols)
    for (const at of sites(s)) {
      const col = labelColumn(files, at);
      const key = `${at.file}:${at.line}:${col}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: s.id, at, col });
    }
  return out;
}

/** score.py `results.json` shape: definitions keyed by occurrence; references are not produced by this smoke (null). */
export function assembleResults(
  symbols: readonly LabelSymbol[],
  files: Readonly<Record<string, string>>,
  answers: Readonly<Record<string, unknown>>,
): Record<string, { definitions: Record<string, unknown>; references: null }> {
  const results: Record<string, { definitions: Record<string, unknown>; references: null }> = {};
  for (const s of symbols) {
    const definitions: Record<string, unknown> = {};
    for (const at of sites(s)) {
      const key = `${at.file}:${at.line}:${labelColumn(files, at)}`;
      definitions[key] = answers[key] ?? null;
    }
    results[s.id] = { definitions, references: null };
  }
  return results;
}

/** Validates --out (new or empty, outside the repository) and creates it; returns its real path. */
export function prepareOutDir(out: string, repoRoot: string): string {
  const resolved = realish(out);
  if (within(resolved, realish(repoRoot))) throw new Error(`--out must be outside the repository: ${resolved}`);
  if (fs.existsSync(resolved) && fs.readdirSync(resolved).length > 0)
    throw new Error(`--out must be new or empty: ${resolved}`);
  fs.mkdirSync(resolved, { recursive: true });
  return fs.realpathSync(resolved);
}

export type Containment = { mode: "sandbox" } | { mode: "unsafe-no-net-sandbox" };

/** Fails closed: without a network sandbox the bundle only runs when the operator passes the explicit unsafe flag. */
export function planContainment(platform: string, haveSandboxExec: boolean, unsafeFlag: boolean): Containment {
  if (platform === "darwin" && haveSandboxExec) return { mode: "sandbox" };
  if (unsafeFlag) return { mode: "unsafe-no-net-sandbox" };
  throw new Error(
    "refusing to run the untrusted bundle: no network sandbox (sandbox-exec on darwin) is available; pass --unsafe-no-net-sandbox to run with node --permission only",
  );
}

export type ProbeName =
  | "tcpConnect"
  | "unixSocketConnect"
  | "readHomeFile"
  | "writeOutsideTemp"
  | "writeInsideTempControl"
  | "permissionReadOutside"
  | "permissionSpawn";

/** What each probe must print. The sandbox probes apply only in sandbox mode; the control proves the write probe can succeed at all. */
export const EXPECTED_PROBES: Record<ProbeName, { expect: string; sandboxOnly: boolean }> = {
  tcpConnect: { expect: "code=EPERM", sandboxOnly: true },
  unixSocketConnect: { expect: "code=EPERM", sandboxOnly: true },
  readHomeFile: { expect: "code=EPERM", sandboxOnly: true },
  writeOutsideTemp: { expect: "code=EPERM", sandboxOnly: true },
  writeInsideTempControl: { expect: "WROTE", sandboxOnly: true },
  permissionReadOutside: { expect: "code=ERR_ACCESS_DENIED", sandboxOnly: false },
  permissionSpawn: { expect: "code=ERR_ACCESS_DENIED", sandboxOnly: false },
};

/** Probes that did not produce the expected output (a missing probe counts as failed). Empty means every layer bit. */
export function failedProbes(
  results: Readonly<Partial<Record<ProbeName, string>>>,
  mode: Containment["mode"],
): string[] {
  const failed: string[] = [];
  for (const [name, spec] of Object.entries(EXPECTED_PROBES) as [ProbeName, (typeof EXPECTED_PROBES)[ProbeName]][]) {
    if (spec.sandboxOnly && mode !== "sandbox") continue;
    const got = results[name];
    if (got !== spec.expect)
      failed.push(`${name}: expected ${spec.expect}, got ${got === undefined ? "nothing" : JSON.stringify(got)}`);
  }
  return failed;
}

/** Reads a JSON file only when it is at most `maxBytes` (checked by stat before any read). */
export function readJsonCapped(file: string, maxBytes: number): unknown {
  const size = fs.statSync(file).size;
  if (size > maxBytes) throw new Error(`${path.basename(file)} is ${size} bytes, over the ${maxBytes} byte cap`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
