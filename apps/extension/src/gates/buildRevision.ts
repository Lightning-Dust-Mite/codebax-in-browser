/**
 * Parser for the build-time revision shown on the options page (CIB-45, TRIAL-01): an evaluation build names the commit it was built from so
 * a tester can compare it with eval-manifest.json. Pure and import-free, in the style of cloudApiOrigin.ts, so wxt.config.ts can share it.
 *
 * Unset or empty means no revision: nothing is rendered and the build is byte-identical to one without this code. Otherwise the value must be
 * exactly 12 lower-case hex digits, or a 40-digit lower-case git sha, which is shortened to its first 12. Nothing else is accepted or normalized.
 */

export type BuildRevisionResult = { ok: true; revision: string | null } | { ok: false; reason: string };

const HEX12 = /^[0-9a-f]{12}$/;
const HEX40 = /^[0-9a-f]{40}$/;

export function parseBuildRevision(raw: string | undefined): BuildRevisionResult {
  if (raw === undefined || raw === "") return { ok: true, revision: null };
  if (HEX12.test(raw)) return { ok: true, revision: raw };
  if (HEX40.test(raw)) return { ok: true, revision: raw.slice(0, 12) };
  return { ok: false, reason: "must be 12 lower-case hex digits or a 40-digit lower-case git sha" };
}

/** The environment variable carrying the revision at build time. Set by tools/tooling-checks/eval-build.mjs. */
export const BUILD_REVISION_ENV = "CBX_BUILD_REVISION";

/** The bundler define that carries the parsed revision (or null) into the options page; see entrypoints/options/main.ts. */
export const BUILD_REVISION_DEFINE = "__CODEBAX_BUILD_REVISION__";

/** The parsed revision from the build environment, or null. Throws on an invalid value so the build fails; the revision is not a secret. */
export function buildRevisionFromEnv(env: Readonly<Record<string, string | undefined>>): string | null {
  const parsed = parseBuildRevision(env[BUILD_REVISION_ENV]);
  if (!parsed.ok) throw new Error(`${BUILD_REVISION_ENV} is invalid: ${parsed.reason}`);
  return parsed.revision;
}
