// One footprint sample of a browser process tree, printed as JSON. The product-path runner (tools/chrome-e2e) spawns this so it uses
// exactly the sampler of run-v2 without importing across tools.
// usage: node dist/sample-once.js --pid <browser pid> --name <label> --cycle <n>
import { realRunner } from "./real-runner.js";
import { takeSample } from "./sampler.js";

export interface SampleOnceArgs {
  readonly pid: number;
  readonly name: string;
  readonly cycle: number;
}

export function parseSampleOnceArgs(argv: readonly string[]): SampleOnceArgs {
  const get = (k: string): string | undefined => {
    const i = argv.indexOf(`--${k}`);
    return i < 0 ? undefined : argv[i + 1];
  };
  const pid = Number(get("pid"));
  const cycle = Number(get("cycle") ?? "0");
  const name = get("name");
  if (!Number.isInteger(pid) || pid <= 1) throw new Error("--pid must be a process id greater than 1");
  if (name === undefined || name === "") throw new Error("--name is required");
  if (!Number.isInteger(cycle) || cycle < 0) throw new Error("--cycle must be a non-negative integer");
  return { pid, name, cycle };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const a = parseSampleOnceArgs(process.argv.slice(2));
    const s = takeSample(realRunner, a.pid, a.name, a.cycle, realRunner.now());
    process.stdout.write(`${JSON.stringify(s)}\n`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
