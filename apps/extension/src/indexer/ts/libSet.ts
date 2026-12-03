// Which TypeScript lib files ship with the offscreen document (CIB-28). Pure: used by the build step that packs them
// (scripts/offscreenLibs.ts) and by tests. The compiler cannot fetch a lib file, so the set is closed under `/// <reference lib>`:
// a file in the set never asks for one that is not. A lib name outside the set is a lib we do not ship, and the indexer abstains
// on it (ADR-0006: a `lib` value we do not ship means the job abstains on it; `coverage.missingLibs` lists it).

const REFERENCE_LIB = /\/\/\/\s*<reference\s+lib\s*=\s*["']([^"']+)["']\s*\/>/g;

/** `lib.<name>.d.ts` for a `/// <reference lib="name" />` value, as the compiler maps it. */
export const libFileName = (ref: string): string => `lib.${ref.toLowerCase()}.d.ts`;

/** Base names a lib file asks for through `/// <reference lib>`. */
export function referencedLibs(text: string): string[] {
  return [...text.matchAll(REFERENCE_LIB)].map((m) => libFileName(m[1] ?? ""));
}

/**
 * Every lib reachable from `roots` through references, sorted. `missing` lists names that were asked for (a root or a reference)
 * but `read` could not supply: a non-empty list means the set is not closed.
 */
export function libClosure(
  roots: readonly string[],
  read: (name: string) => string | undefined,
): { names: string[]; missing: string[] } {
  const seen = new Set<string>();
  const missing = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const name = stack.pop() as string;
    if (seen.has(name) || missing.has(name)) continue;
    const text = read(name);
    if (text === undefined) {
      missing.add(name);
      continue;
    }
    seen.add(name);
    stack.push(...referencedLibs(text));
  }
  return { names: [...seen].sort(), missing: [...missing].sort() };
}
