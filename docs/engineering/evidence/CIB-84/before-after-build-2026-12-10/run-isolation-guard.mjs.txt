// Usage: node run-isolation-guard.mjs <builtOutDir> <extension-package.json> <path to apps/extension/scripts/bundleIsolation.ts>
// Runs the repo's builtIsolationProblems (the function check-built.ts calls) on an output directory. Exit 1 on any problem.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const [outDir, pkgPath, guardPath] = process.argv.slice(2);
const { builtIsolationProblems } = await import(pathToFileURL(guardPath).href);
const walk = (d, o = []) => {
  for (const n of readdirSync(d).sort()) {
    const p = join(d, n);
    statSync(p).isDirectory() ? walk(p, o) : o.push(p);
  }
  return o;
};
const files = walk(outDir).map((p) => {
  const rel = relative(outDir, p).split(sep).join('/');
  return { path: rel, text: /\.(js|mjs|cjs|html|css|json)$/.test(rel) ? readFileSync(p, 'utf8') : '' };
});
const problems = builtIsolationProblems(files, JSON.parse(readFileSync(pkgPath, 'utf8')));
console.log(`bundle isolation: ${files.length} files scanned, ${problems.length} problem(s)`);
for (const p of problems) console.log(`  ${p}`);
process.exit(problems.length ? 1 : 0);
