import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseLockfile } from "./licences.mjs";

// Manual, network-using generator for licence-snapshot.json (CIB-38). NEVER run by CI or by the gate. It records, for every
// lockfile package, the licence the npm registry lists for that exact version, bound to the lockfile integrity. A licence it
// cannot normalise is recorded as null (the gate then fails it). It does not read tarballs, so a snapshot is the registry's
// claim, not verified package contents. Review the diff of the snapshot like any other dependency change.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const out = path.join(root, "tools/quality-gates/licence-snapshot.json");

/** Registry `license` / `licenses` fields as an SPDX-ish string, or null when absent or not a plain string/array. */
export function declaredLicence(doc) {
  const one = (l) => (typeof l === "string" ? l : typeof l?.type === "string" ? l.type : null);
  if (typeof doc.license === "string" || (doc.license && typeof doc.license === "object")) return one(doc.license);
  if (Array.isArray(doc.licenses) && doc.licenses.length > 0) {
    const all = doc.licenses.map(one);
    return all.every((l) => l !== null) ? `(${all.join(" OR ")})` : null;
  }
  return null;
}

async function fetchDoc(name, version) {
  const url = `https://registry.npmjs.org/${name.replace("/", "%2F")}/${version}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
      if (res.status < 500 || attempt >= 3) throw new Error(`${url}: HTTP ${res.status}`);
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const lock = parseLockfile(readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8"));
  const packages = {};
  const entries = [...lock].sort(([a], [b]) => a.localeCompare(b));
  for (let i = 0; i < entries.length; i += 8) {
    await Promise.all(
      entries.slice(i, i + 8).map(async ([pkg, integrity]) => {
        const at = pkg.lastIndexOf("@");
        const doc = await fetchDoc(pkg.slice(0, at), pkg.slice(at + 1));
        packages[pkg] = { licence: declaredLicence(doc), integrity };
      }),
    );
  }
  const sorted = Object.fromEntries(Object.entries(packages).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(
    out,
    `${JSON.stringify({ source: "npm registry per-version metadata (declared, not tarball-verified)", packages: sorted }, null, 2)}\n`,
  );
  console.log(`wrote ${Object.keys(sorted).length} packages to ${path.relative(root, out)}`);
}
