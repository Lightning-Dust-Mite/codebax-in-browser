#!/usr/bin/env node
// CIB-65 mobile perf harness skeleton runner. Usage: node run.mjs --profile <name> --out <file.json>
// Never launches a browser. DESKTOP_PROXY runs only the harness self-test; device profiles emit NOT_RUN records.
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { buildResult, formatSummary, profileNames, runSelfTest, validateResult } from "./lib.mjs";

export function parseArgs(argv) {
  const out = { profile: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--profile") out.profile = argv[++i] ?? null;
    else if (a === "--out") out.out = argv[++i] ?? null;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!out.profile) throw new Error(`--profile is required (${profileNames().join("|")})`);
  if (!profileNames().includes(out.profile)) throw new Error(`unknown profile: ${out.profile}`);
  if (!out.out) throw new Error("--out <json> is required");
  return out;
}

export function execute(profile) {
  if (profile !== "DESKTOP_PROXY") return buildResult({ profile });
  const selfTest = runSelfTest();
  const draft = buildResult({ profile, selfTest });
  const back = JSON.parse(JSON.stringify(draft));
  const same = JSON.stringify(back) === JSON.stringify(draft) && validateResult(back).length === 0;
  return buildResult({ profile, selfTest, roundTripOk: same });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = execute(args.profile);
    const errs = validateResult(result);
    if (errs.length) throw new Error(`invalid result: ${errs.join("; ")}`);
    writeFileSync(args.out, `${JSON.stringify(result, null, 2)}\n`);
    console.log(formatSummary(result));
    const st = result.harness_selftest;
    process.exit(st && !(st.harness_ok && st.schema_round_trip_ok) ? 1 : 0);
  } catch (e) {
    console.error(String(e.message ?? e));
    process.exit(2);
  }
}
