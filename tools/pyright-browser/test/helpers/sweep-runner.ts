// Test helper, run in a child node process (the dynamic-import hook only works with --experimental-vm-modules, which the vitest worker lacks).
// Usage: node [--experimental-vm-modules] sweep-runner.ts <normal|omit-hook>. Prints the sweep report and its failures as JSON.
import { createGuestContext, runSweep, sweepFailures } from "../../src/smoke-probes.ts";

const omitHook = process.argv[2] === "omit-hook";
const report = await runSweep(createGuestContext(), omitHook);
console.log(JSON.stringify({ report, failures: sweepFailures(report) }));
