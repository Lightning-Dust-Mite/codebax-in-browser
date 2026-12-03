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

/** One query per labelled symbol, at its definition site: the position a find-usages request starts from. */
export function buildReferenceQueries(
  symbols: readonly LabelSymbol[],
  files: Readonly<Record<string, string>>,
): Query[] {
  return symbols.map((s) => ({ id: s.id, at: s.def, col: labelColumn(files, s.def) }));
}

/** score.py `results.json` shape: definitions keyed by occurrence; references per symbol id, or null when none were produced. */
export function assembleResults(
  symbols: readonly LabelSymbol[],
  files: Readonly<Record<string, string>>,
  answers: Readonly<Record<string, unknown>>,
  referenceAnswers: Readonly<Record<string, readonly string[] | null>> = {},
): Record<string, { definitions: Record<string, unknown>; references: readonly string[] | null }> {
  const results: Record<string, { definitions: Record<string, unknown>; references: readonly string[] | null }> = {};
  for (const s of symbols) {
    const definitions: Record<string, unknown> = {};
    for (const at of sites(s)) {
      const key = `${at.file}:${at.line}:${labelColumn(files, at)}`;
      definitions[key] = answers[key] ?? null;
    }
    results[s.id] = { definitions, references: referenceAnswers[s.id] ?? null };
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

export type Containment = { mode: "sandbox" } | { mode: "hosted-linux-ci" };

/**
 * Fails closed: the untrusted bundle only runs under the macOS sandbox-exec profile. There is deliberately no override flag or
 * environment variable; a host without sandbox-exec must not run it (see OVERLAY-NODE-SMOKE.md, Proposed stronger isolation).
 */
export function planContainment(platform: string, haveSandboxExec: boolean): Containment {
  if (platform === "darwin" && haveSandboxExec) return { mode: "sandbox" };
  throw new Error(
    "refusing to run the untrusted bundle: the OS-level network sandbox (sandbox-exec on darwin) is not available, and there is no override",
  );
}

/**
 * CI-only containment (CIB-75): the bundle runs as an unprivileged uid inside an empty network namespace under `node --permission`, on an
 * ephemeral GitHub-hosted runner VM. It is selected ONLY by an explicit `--containment hosted-linux-ci` AND this environment check; a
 * developer Mac (platform darwin, no GITHUB_ACTIONS and no RUNNER_ENVIRONMENT=github-hosted) can never reach it by accident, and
 * `planContainment` above is unchanged. The VM, not node:vm and not --permission, is the boundary: there is no second OS filesystem layer.
 */
export function planHostedContainment(
  platform: string,
  env: Readonly<Record<string, string | undefined>>,
  haveTools: boolean,
): Containment {
  if (
    platform === "linux" &&
    env.GITHUB_ACTIONS === "true" &&
    env.RUNNER_ENVIRONMENT === "github-hosted" &&
    env.CI === "true" &&
    haveTools
  )
    return { mode: "hosted-linux-ci" };
  throw new Error(
    "refusing hosted-linux-ci containment: it needs linux on a GitHub-hosted runner (GITHUB_ACTIONS, RUNNER_ENVIRONMENT=github-hosted, CI) with sudo, unshare and setpriv",
  );
}

const VALUE_OPTIONS = [
  "--bundle",
  "--manifest",
  "--fixture",
  "--out",
  "--score",
  "--containment",
  "--expect-engine-sha256",
  "--expect-stdlib-sha256",
] as const;

/** Strict argv parsing: every token must be a known `--option` followed by a value; anything else is a usage error (exit 2 in the CLI). */
export function parseSmokeArgs(argv: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i] as string;
    if (!(VALUE_OPTIONS as readonly string[]).includes(name)) throw new Error(`usage error: unknown argument ${name}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`usage error: ${name} needs a value`);
    if (out.has(name)) throw new Error(`usage error: ${name} given twice`);
    out.set(name, value);
  }
  return out;
}

export type ProbeName =
  | "tcpConnect"
  | "unixSocketConnect"
  | "readHomeFile"
  | "writeOutsideTemp"
  | "writeInsideTempControl"
  | "permissionReadOutside"
  | "permissionSpawn";

/** What each probe must print. The write control proves the write probe can succeed at all. */
export const EXPECTED_PROBES: Record<ProbeName, { expect: string }> = {
  tcpConnect: { expect: "code=EPERM" },
  unixSocketConnect: { expect: "code=EPERM" },
  readHomeFile: { expect: "code=EPERM" },
  writeOutsideTemp: { expect: "code=EPERM" },
  writeInsideTempControl: { expect: "WROTE" },
  permissionReadOutside: { expect: "code=ERR_ACCESS_DENIED" },
  permissionSpawn: { expect: "code=ERR_ACCESS_DENIED" },
};

export type HostedProbeName =
  | "tcpConnect"
  | "tcpControl"
  | "unixSocketConnect"
  | "unixSocketControl"
  | "readHomeFile"
  | "readHomeControl"
  | "writeOutsideTemp"
  | "writeInsideTempControl"
  | "permissionReadOutside"
  | "permissionSpawn";

/**
 * Linux hosted-CI expectations. Each denial probe has a control that must succeed outside the wrapper, otherwise a denial could be a
 * broken probe. The denied codes come from the layer that enforces them: ENETUNREACH (empty network namespace, loopback down), EACCES
 * (unprivileged uid against owner-only files and sockets) and ERR_ACCESS_DENIED (node --permission).
 */
export const EXPECTED_PROBES_HOSTED: Record<HostedProbeName, { expect: string }> = {
  tcpConnect: { expect: "code=ENETUNREACH" },
  tcpControl: { expect: "CONNECTED" },
  unixSocketConnect: { expect: "code=EACCES" },
  unixSocketControl: { expect: "CONNECTED" },
  readHomeFile: { expect: "code=EACCES" },
  readHomeControl: { expect: "READ" },
  writeOutsideTemp: { expect: "code=EACCES" },
  writeInsideTempControl: { expect: "WROTE" },
  permissionReadOutside: { expect: "code=ERR_ACCESS_DENIED" },
  permissionSpawn: { expect: "code=ERR_ACCESS_DENIED" },
};

/** Probes that did not produce the expected output (a missing probe counts as failed). Empty means every layer bit. */
export function failedProbes(
  results: Readonly<Partial<Record<string, string>>>,
  expected: Readonly<Record<string, { expect: string }>> = EXPECTED_PROBES,
): string[] {
  const failed: string[] = [];
  for (const [name, spec] of Object.entries(expected)) {
    const got = results[name];
    if (got !== spec.expect)
      failed.push(`${name}: expected ${spec.expect}, got ${got === undefined ? "nothing" : JSON.stringify(got)}`);
  }
  return failed;
}

/**
 * Reads a JSON file that an UNTRUSTED process may have written. The file is opened without following a symlink (O_NOFOLLOW) and without
 * blocking (a FIFO cannot hang the parent); everything is judged on the open descriptor (a regular file, one hard link, owned by
 * `expectUid` when given, at most `maxBytes`), and the bytes are read from that descriptor, so nothing can be swapped in between. No message
 * contains file content: a parse failure reports only the size.
 */
export function readJsonCapped(file: string, maxBytes: number, expectUid?: number): unknown {
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    throw new Error(`${path.basename(file)} cannot be opened safely (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw new Error(`${path.basename(file)} is not a plain single-link file`);
    if (expectUid !== undefined && st.uid !== expectUid)
      throw new Error(`${path.basename(file)} is not owned by the expected uid`);
    if (st.size > maxBytes)
      throw new Error(`${path.basename(file)} is ${st.size} bytes, over the ${maxBytes} byte cap`);
    const text = fs.readFileSync(fd, "utf8");
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${path.basename(file)} (${st.size} bytes) is not valid JSON`);
    }
  } finally {
    fs.closeSync(fd);
  }
}
