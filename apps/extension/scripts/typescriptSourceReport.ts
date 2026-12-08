// Build step (CIB-28): record, for every chunk the bundler emits, the sha256 of the SOURCE of each `typescript` package module it
// bundled (as loaded, before any minification) and which modules look like a compiler. check-built binds the offscreen lint's
// compiler exemptions to this record: the exemptions are honoured only when the chunk really contains the pinned compiler bytes
// (lib/typescript.js, sha256 equal to TYPESCRIPT_PIN) and no other compiler-like module. The report is written OUTSIDE the shipped
// extension (`.output-report/`, git-ignored). Runs under Node at build time only; not shipped. No new dependency.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type TypescriptModule = { path: string; sha256: string; bytes: number };
export type ChunkReport = { typescript: TypescriptModule[]; compilerLike: string[]; conflicts?: string[] };
export type SourceReport = { schema: 1; chunks: Record<string, ChunkReport> };
export const REPORT_FILE = "typescript-sources.json";
export const PINNED_MODULE_PATH = "lib/typescript.js";

const PKG_SEGMENT = "/node_modules/typescript/";
const cleanId = (id: string): string => id.split("?")[0]?.replaceAll("\\", "/") ?? id;

/** Path inside the `typescript` package of a module id, or undefined when the module is not part of that package. */
export function typescriptPackagePath(id: string): string | undefined {
  const clean = cleanId(id);
  const at = clean.lastIndexOf(PKG_SEGMENT);
  return at < 0 ? undefined : clean.slice(at + PKG_SEGMENT.length);
}

/** A module that DEFINES compiler entry points (not one that merely calls them). */
export function looksLikeCompiler(code: string): boolean {
  return (
    /\bfunction\s+createLanguageService\s*\(/.test(code) &&
    /\bfunction\s+createSourceFile\s*\(/.test(code) &&
    /\bSyntaxKind\b/.test(code)
  );
}

export const sha256Of = (code: string): string => createHash("sha256").update(code, "utf8").digest("hex");

/**
 * Bind a chunk to the pinned compiler: exactly one `typescript` package module, `lib/typescript.js`, and no other compiler-like
 * module (a second copy, vendored or renamed). Returns its source sha256 when bound, else the problems (exemptions are refused).
 */
export function bindBundledCompiler(report: unknown, chunkFile: string): { sourceSha256?: string; problems: string[] } {
  const r = report as Partial<SourceReport> | null | undefined;
  if (r === null || r === undefined || r.schema !== 1 || typeof r.chunks !== "object" || r.chunks === null)
    return { problems: ["typescript source report is missing or malformed: compiler exemptions are refused"] };
  const chunk = r.chunks[chunkFile];
  if (chunk === undefined || !Array.isArray(chunk.typescript) || !Array.isArray(chunk.compilerLike))
    return { problems: [`typescript source report has no entry for ${chunkFile}: compiler exemptions are refused`] };
  const problems: string[] = [];
  if (Array.isArray(chunk.conflicts) && chunk.conflicts.length > 0)
    problems.push(`the same module was loaded with different sources: ${JSON.stringify(chunk.conflicts)}`);
  const [only] = chunk.typescript;
  if (chunk.typescript.length !== 1 || only === undefined || only.path !== PINNED_MODULE_PATH)
    problems.push(
      `the chunk must bundle exactly the typescript module ${PINNED_MODULE_PATH}, found ${JSON.stringify(chunk.typescript.map((m) => m.path))}`,
    );
  const expected = [`pkg:${PINNED_MODULE_PATH}`];
  if (JSON.stringify([...chunk.compilerLike].sort()) !== JSON.stringify(expected))
    problems.push(
      `compiler-like modules in the chunk must be exactly ${JSON.stringify(expected)}, found ${JSON.stringify(chunk.compilerLike)}`,
    );
  if (problems.length > 0) return { problems };
  return { sourceSha256: (only as TypescriptModule).sha256, problems: [] };
}

type Bundle = Record<string, { type: string; moduleIds?: string[]; modules?: Record<string, unknown> }>;
const modules = new Map<string, { pkg?: string; sha256: string; bytes: number; compilerLike: boolean }>();
const conflicting = new Set<string>();
type ModuleRecord = { pkg?: string; sha256: string; bytes: number; compilerLike: boolean };
/** The same module id loaded twice with different sources (a transform ran differently, or the file changed mid-build) is a conflict. */
function recordModule(id: string, record: ModuleRecord): void {
  const previous = modules.get(id);
  if (previous !== undefined && previous.sha256 !== record.sha256) conflicting.add(id);
  modules.set(id, record);
}
const chunks: Record<string, ChunkReport> = {};

/** Minimal structural Vite/Rolldown plugin (vite is not a direct dependency). `pre`: it sees each module's source as loaded. */
export function typescriptSourceReportPlugin(reportDir = ".output-report"): {
  name: string;
  enforce: "pre";
  configResolved(config: { root: string }): void;
  transform(code: string, id: string): null;
  generateBundle(options: unknown, bundle: Bundle): void;
} {
  let root = process.cwd();
  return {
    name: "codebax-typescript-source-report",
    enforce: "pre",
    configResolved(config) {
      root = config.root;
    },
    transform(code, id) {
      const pkg = typescriptPackagePath(id);
      const compilerLike = looksLikeCompiler(code);
      if (pkg !== undefined || compilerLike)
        recordModule(cleanId(id), {
          ...(pkg === undefined ? {} : { pkg }),
          sha256: sha256Of(code),
          bytes: Buffer.byteLength(code, "utf8"),
          compilerLike,
        });
      return null;
    },
    generateBundle(_options, bundle) {
      for (const [file, chunk] of Object.entries(bundle)) {
        if (chunk.type !== "chunk") continue;
        const ids = (chunk.moduleIds ?? Object.keys(chunk.modules ?? {})).map(cleanId);
        const typescript: TypescriptModule[] = [];
        const compilerLike: string[] = [];
        for (const id of ids) {
          const m = modules.get(id);
          if (m === undefined) continue;
          if (m.pkg !== undefined) typescript.push({ path: m.pkg, sha256: m.sha256, bytes: m.bytes });
          if (m.compilerLike)
            compilerLike.push(m.pkg !== undefined ? `pkg:${m.pkg}` : `file:${path.relative(root, id)}`);
        }
        const conflicts = ids.filter((id) => conflicting.has(id));
        chunks[file] = { typescript, compilerLike, ...(conflicts.length > 0 ? { conflicts } : {}) };
      }
      const dir = path.join(root, reportDir);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, REPORT_FILE),
        `${JSON.stringify({ schema: 1, chunks } satisfies SourceReport, null, 2)}\n`,
      );
    },
  };
}
