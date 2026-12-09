// CIB-109: Firefox lane of the golden journeys. Node >= 22, no dependencies.
//
//   node tools/chrome-e2e/golden/firefoxLane.mjs --plan                      (no browser: every scenario NOT_RUN with its reason)
//   node tools/chrome-e2e/golden/firefoxLane.mjs --firefox <bin> --geckodriver <bin> --built <dir> --scratch <empty dir> --out <result.json>
//
// Only what WebDriver can observe against the local fixture layer is run: the real product background indexing the CIB-152 fixture
// repository (productRun.mjs, own temp profile, loopback, ephemeral ports). Scenarios not expressible that way are NOT_RUN with the reason
// declared in golden/browsers.mjs. A scenario whose expectation is only partly observed is NOT_VERIFIED (never PASS) and lists what is
// not covered. Exit codes follow the Chromium runner (report.mjs EXIT): 0 PASS, 1 FAIL, 3 NOT_RUN.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { plansFor } from "./browsers.mjs";
import { EXIT } from "./report.mjs";

const productRun = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../firefox-e2e/productRun.mjs"); // spawned, never imported (tool boundary)

/**
 * @param {object|null} product productRun result (see productRun.mjs) or null when no browser run was made
 * @param {string} [notRunReason] why there is no product result
 */
export function evaluateFirefox(product, notRunReason = "no Firefox run was made (--plan)") {
  // productRun.mjs writes its own verdict (judgeProduct) into the result; the lane trusts only an explicit pass and no harness error
  const verdict = product?.verdict ?? null;
  const pipelineOk = verdict?.pass === true && product.error === undefined;
  return plansFor("firefox").map(({ scenario, plan }) => {
    const base = { id: scenario.id, title: scenario.title, browser: "firefox", expected: scenario.expect };
    if (!plan.runnable) return { ...base, status: "NOT_RUN", reason: plan.gap };
    if (product === null) return { ...base, status: "NOT_RUN", reason: notRunReason };
    if (!pipelineOk)
      return {
        ...base,
        status: "FAIL",
        reason: product.error ?? "pipeline checks failed",
        checks: verdict?.checks,
      };
    return {
      ...base,
      status: "NOT_VERIFIED",
      reason: `observed: ${plan.pipeline}. Not observed: ${plan.uncovered}`,
      checks: verdict.checks,
    };
  });
}

/** Overall: FAIL beats NOT_RUN beats NOT_VERIFIED; PASS only if every runnable scenario is PASS (none is today). */
export function overallFirefox(results) {
  const has = (s) => results.some((r) => r.status === s);
  const status = has("FAIL") ? "FAIL" : has("NOT_RUN") ? "NOT_RUN" : has("NOT_VERIFIED") ? "NOT_VERIFIED" : "PASS";
  return { status, exitCode: status === "FAIL" ? EXIT.FAIL : status === "PASS" ? EXIT.PASS : EXIT.NOT_RUN };
}

export function parseGoldenArgs(argv) {
  if (argv.length === 1 && argv[0] === "--plan") return { plan: true };
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    if (!["--firefox", "--geckodriver", "--built", "--scratch", "--out"].includes(k))
      throw new Error(`unknown argument ${k}`);
    if (argv[i + 1] === undefined) throw new Error(`${k} needs a value`);
    out[k.slice(2)] = argv[i + 1];
  }
  for (const k of ["firefox", "geckodriver", "built", "scratch", "out"])
    if (out[k] === undefined) throw new Error(`--${k} is required`);
  return out;
}

/** Run productRun.mjs and read its result. A result file left by an earlier run is removed first, so it can never be mistaken for this run's. */
export function runProduct(opts, spawn = spawnSync) {
  fs.mkdirSync(opts.scratch, { recursive: true });
  const raw = path.join(opts.scratch, "product-run.json");
  fs.rmSync(raw, { force: true });
  const r = spawn(
    process.execPath,
    [
      productRun,
      "--firefox",
      opts.firefox,
      "--geckodriver",
      opts.geckodriver,
      "--built",
      opts.built,
      "--scratch",
      opts.scratch,
      "--out",
      raw,
      "--drip-ms",
      "3000",
    ],
    { stdio: "inherit" },
  );
  if (fs.existsSync(raw)) return { product: JSON.parse(fs.readFileSync(raw, "utf8")), reason: undefined };
  return { product: null, reason: `the Firefox product run produced no result (exit ${r.status})` };
}

async function main() {
  const opts = parseGoldenArgs(process.argv.slice(2));
  let product = null;
  let reason;
  if (!opts.plan) ({ product, reason } = runProduct(opts));
  const results = evaluateFirefox(product, reason);
  const verdict = overallFirefox(results);
  for (const r of results) console.log(`${r.status} ${r.id} ${r.reason ?? ""}`);
  console.log(`overall: ${verdict.status}`);
  if (opts.out)
    fs.writeFileSync(
      opts.out,
      `${JSON.stringify({ ticket: "CIB-109", browser: "firefox", verdict, results }, null, 2)}\n`,
    );
  process.exitCode = verdict.exitCode;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
