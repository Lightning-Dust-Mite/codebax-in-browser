/** New or modified files between two `path -> mtimeMs` snapshots. Every extension counts: the bundle includes `.pyi`, `LICENSE` and `VERSIONS`. */
export function selectEmitted(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): string[] {
  return [...after].filter(([p, mtime]) => before.get(p) !== mtime).map(([p]) => p);
}
