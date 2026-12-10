// Usage: node build-manifest.mjs manifest <dir> > out.json
//        node build-manifest.mjs compare <a.json> <b.json>
// Stdlib only. Lists every file under <dir> with size, sha256 and gzip size.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';

function walk(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'manifest') {
  const files = walk(a).map((p) => {
    const buf = readFileSync(p);
    return {
      path: relative(a, p),
      bytes: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex'),
      gzipBytes: gzipSync(buf, { level: 9 }).length,
    };
  });
  process.stdout.write(`${JSON.stringify({ fileCount: files.length, files }, null, 2)}\n`);
} else if (cmd === 'compare') {
  const load = (f) => new Map(JSON.parse(readFileSync(f, 'utf8')).files.map((x) => [x.path, x]));
  const A = load(a);
  const B = load(b);
  const lines = [];
  for (const k of [...new Set([...A.keys(), ...B.keys()])].sort()) {
    const x = A.get(k);
    const y = B.get(k);
    if (!x) lines.push(`ADDED   ${k} ${y.bytes} B`);
    else if (!y) lines.push(`REMOVED ${k} ${x.bytes} B`);
    else if (x.sha256 !== y.sha256) lines.push(`CHANGED ${k} ${x.bytes} -> ${y.bytes} B (gzip ${x.gzipBytes} -> ${y.gzipBytes})`);
  }
  console.log(lines.length ? lines.join('\n') : 'IDENTICAL');
  process.exitCode = lines.length ? 1 : 0;
} else {
  console.error('usage: manifest <dir> | compare <a.json> <b.json>');
  process.exit(2);
}
