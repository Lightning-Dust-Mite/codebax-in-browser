#!/usr/bin/env node
// Website content audit generator (CIB-85). Read-only: lists tracked files,
// scans text, prints Markdown tables. Writes nothing and runs no repo code.
// Usage: node tools/website-audit/website-audit.mjs <classification|exposure|links>
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

export const REPO_URL = "github.com/Lightning-Dust-Mite/codebax-in-browser";

/** Exposure patterns. `kind` is the record's finding kind. */
export const PATTERNS = [
  {
    kind: "workstation path",
    re: /(\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|[A-Za-z]:\\Users\\|\/private\/tmp|\/var\/folders|\/tmp\/|~\/)/,
  },
  { kind: "private-packet reference", re: /founder-test\// },
];

/** Ordered path rules; first match wins. `base` is the class before exposure. */
export const RULES = [
  { re: /^docs\/discovery\/adr\/0014-/, base: "internal-only" },
  { re: /^docs\/discovery\/adr\/0021-/, base: "owner-review-first" },
  { re: /^docs\/discovery\/adr\//, base: "public-candidate" },
  {
    re: /^docs\/discovery\/(FOUNDER-DECISIONS|CORRECTIONS|handoff\/|security-review-|chrome-web-store-policy-note)/,
    base: "internal-only",
  },
  { re: /^docs\/discovery\/mobile\/(data|prototype)\//, base: "internal-only" },
  { re: /^docs\/discovery\/mobile\/measurement-plan/, base: "internal-only" },
  { re: /^docs\/discovery\/py-engine\/OVERLAY-/, base: "internal-only" },
  { re: /^docs\/corpus\//, base: "internal-only" },
  { re: /^docs\/engineering\/proposals\//, base: "internal-only" },
  { re: /^docs\/engineering\/evidence\//, base: "evidence" },
  {
    re: /^docs\/engineering\/(QUALITY-GATES|HOSTED-CHROME-E2E|DEV-BUILD|SNAPSHOT-CAPS|WORKLOAD-CLASSIFICATION|PY-ENGINE-LICENCE-INVENTORY|DATA-RETENTION)\.md$/,
    base: "public-candidate",
  },
  { re: /^docs\/engineering\//, base: "internal-only" },
  { re: /^docs\/DEPENDENCY-LICENSES\.md$/, base: "public-candidate" },
  { re: /^docs\/discovery\//, base: "public-candidate" },
  { re: /^docs\/architecture\//, base: "public-candidate" },
];

/** Per-file overrides where policy and link disagree (audit finding F1). */
export const OVERRIDES = {
  "docs/discovery/threat-model-draft.md": "internal-only",
};

export function baseClass(path) {
  if (path in OVERRIDES) return OVERRIDES[path];
  for (const r of RULES) if (r.re.test(path)) return r.base;
  return "internal-only";
}

export function scanText(text) {
  const hits = [];
  text.split("\n").forEach((line, i) => {
    for (const p of PATTERNS) if (p.re.test(line)) hits.push({ line: i + 1, kind: p.kind });
  });
  return hits;
}

/** Final class from base class, link state and exposure hit count. */
export function finalClass(base, linked, hits) {
  if (base === "evidence") return "evidence";
  if (base === "internal-only") return linked ? "internal-only (linked: owner decision)" : "internal-only";
  if (base === "owner-review-first") return hits ? "needs-scrub" : "owner-review-first";
  return hits ? "needs-scrub" : "public-ready (pattern scan only)";
}

export function action(cls, linked, hits) {
  if (cls.startsWith("internal-only (linked")) return "owner decision: unlink, or approve for publication";
  if (cls === "internal-only") return hits ? "keep unpublished (exposure noted)" : "keep unpublished";
  if (cls === "evidence") return "keep unpublished";
  if (cls === "needs-scrub")
    return linked ? "owner decision: scrub or unlink (linked today)" : "scrub before any publication";
  if (cls === "owner-review-first") return "owner review before listing";
  return linked ? "none from this scan; human read NOT_VERIFIED" : "none from this scan; owner decides publication";
}

/** Repo links of the form github.com/<org>/<repo>/(blob|tree)/<branch>/<path>. */
export function extractRepoLinks(text) {
  const re = new RegExp(`${REPO_URL.replace(/\./g, "\\.")}/(blob|tree)/([^/\\s)"']+)/([^)\\s"'#]+)`, "g");
  const out = [];
  text.split("\n").forEach((line, i) => {
    for (const m of line.matchAll(re)) out.push({ line: i + 1, branch: m[2], path: m[3] });
  });
  return out;
}

/** Relative markdown links (./x.md, ../x.md); anchors and queries stripped. */
export function extractRelativeLinks(text) {
  const out = [];
  text.split("\n").forEach((line, i) => {
    for (const m of line.matchAll(/\]\((\.\.?\/[^)\s#?]*)/g)) out.push({ line: i + 1, target: m[1] });
  });
  return out;
}

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const tracked = (...p) =>
  git("ls-files", "-z", "--", ...p)
    .split("\0")
    .filter(Boolean);

function siteFiles() {
  return tracked("apps/website/site-content").filter((f) => /\.mdx?$/.test(f));
}

function branchHas(branch, path) {
  try {
    git("rev-parse", "--verify", "--quiet", `origin/${branch}`);
  } catch {
    return "NOT_VERIFIED";
  }
  try {
    git("cat-file", "-e", `origin/${branch}:${path}`);
    return "yes";
  } catch {
    return "NO";
  }
}

function linkedSet() {
  const set = new Map();
  for (const f of siteFiles()) {
    for (const l of extractRepoLinks(readFileSync(f, "utf8"))) {
      if (!set.has(l.path)) set.set(l.path, new Set());
      set.get(l.path).add(f);
    }
  }
  return set;
}

function exposureRows() {
  const linked = linkedSet();
  const rows = [];
  for (const f of tracked("docs", "README.md")) {
    if (!/\.(md|txt|json|ts|js|css|html|svg|yml|patch)$/.test(f)) continue;
    if (f.startsWith("docs/engineering/evidence/")) continue;
    const hits = scanText(readFileSync(f, "utf8"));
    for (const h of hits) rows.push({ path: f, ...h, linked: linked.has(f) });
  }
  return rows;
}

function classification() {
  const linked = linkedSet();
  const hitsBy = new Map();
  for (const r of exposureRows()) hitsBy.set(r.path, (hitsBy.get(r.path) ?? 0) + 1);
  const files = tracked("docs").filter((f) => !f.startsWith("docs/engineering/evidence/"));
  const lines = [
    "| path | class | linked from website | exposure hits | recommended action |",
    "|---|---|---|---|---|",
  ];
  for (const f of files) {
    const n = hitsBy.get(f) ?? 0;
    const isLinked = linked.has(f);
    const cls = finalClass(baseClass(f), isLinked, n);
    lines.push(`| \`${f}\` | ${cls} | ${isLinked ? "yes" : "no"} | ${n} | ${action(cls, isLinked, n)} |`);
  }
  const ev = new Map();
  for (const f of tracked("docs/engineering/evidence")) {
    const d = f.split("/").slice(0, 4).join("/");
    const e = ev.get(d) ?? { files: 0, hits: 0 };
    e.files += 1;
    if (/\.(md|txt|json|ts|js|css|html|svg|yml|patch)$/.test(f)) e.hits += scanText(readFileSync(f, "utf8")).length;
    ev.set(d, e);
  }
  lines.push(
    "",
    "Evidence directories (one row per directory; class evidence, never linked as raw evidence):",
    "",
    "| directory | files | exposure hits | recommended action |",
    "|---|---|---|---|",
  );
  for (const [d, e] of [...ev].sort()) lines.push(`| \`${d}/\` | ${e.files} | ${e.hits} | keep unpublished |`);
  return lines.join("\n");
}

function exposure() {
  const rows = exposureRows();
  const lines = [
    "| path:line | kind | linked from website | severity | owner decision needed |",
    "|---|---|---|---|---|",
  ];
  for (const r of rows) {
    const cls = finalClass(baseClass(r.path), r.linked, 1);
    const sev = r.linked ? "Medium" : "Low";
    const dec = r.linked
      ? "scrub / unlink / accept"
      : cls === "evidence" || cls.startsWith("internal-only")
        ? "accept (unpublished)"
        : "scrub before publication";
    lines.push(`| \`${r.path}:${r.line}\` | ${r.kind} | ${r.linked ? "yes" : "no"} | ${sev} | ${dec} |`);
  }
  return lines.join("\n");
}

function links() {
  const lines = [
    "| website page | line | target | branch | exists in this tree | exists on branch ref |",
    "|---|---|---|---|---|---|",
  ];
  const rel = ["| website page | line | relative target | resolves |", "|---|---|---|---|"];
  for (const f of siteFiles()) {
    const text = readFileSync(f, "utf8");
    for (const l of extractRepoLinks(text)) {
      lines.push(
        `| \`${f}\` | ${l.line} | \`${l.path}\` | ${l.branch} | ${existsSync(l.path) ? "yes" : "NO"} | ${branchHas(l.branch, l.path)} |`,
      );
    }
    for (const l of extractRelativeLinks(text)) {
      const base = normalize(join(dirname(f), l.target));
      const ok = [base, `${base}.md`, `${base}.mdx`, join(base, "index.md")].some((c) => existsSync(c));
      rel.push(`| \`${f}\` | ${l.line} | \`${l.target}\` | ${ok ? "yes" : "NO"} |`);
    }
  }
  return [lines.join("\n"), "", rel.join("\n")].join("\n");
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const mode = process.argv[2];
  const fn = { classification, exposure, links }[mode];
  if (!fn) {
    console.error("usage: website-audit.mjs <classification|exposure|links>");
    process.exit(2);
  }
  console.log(fn());
}
