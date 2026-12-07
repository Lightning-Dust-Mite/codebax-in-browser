import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// ADR-0015 section 6 `check:output`: fails when the static build output loads a remote script, stylesheet or preload, or
// references a known analytics or telemetry host. Prints the file and rule, never page content. Offline; reads only the
// directory given as the first argument.

const RULES = [
  { id: "remote-script", re: /<script\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i },
  {
    id: "remote-stylesheet",
    re: /<link\b[^>]*\brel\s*=\s*["']?(?:stylesheet|preload|modulepreload)[^>]*\bhref\s*=\s*["']?(?:https?:)?\/\//i,
  },
  {
    id: "analytics-host",
    re: /googletagmanager\.com|google-analytics\.com|plausible\.io|umami\.is|segment\.com|algolia(?:net)?\.(?:com|net)/i,
  },
];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (/\.(?:html|js|css)$/.test(name)) yield full;
  }
}

const dir = process.argv[2];
if (dir === undefined) {
  console.error("usage: check-output.mjs <build-dir>");
  process.exit(2);
}
let files = 0;
const problems = [];
for (const file of walk(dir)) {
  files++;
  const text = readFileSync(file, "utf8");
  for (const rule of RULES) {
    if (rule.id === "analytics-host" && !file.endsWith(".html")) continue;
    if (rule.re.test(text)) problems.push(`${path.relative(dir, file)}: ${rule.id}`);
  }
}
if (files === 0) problems.push("no output files found");
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`check:output ok (${files} files)`);
