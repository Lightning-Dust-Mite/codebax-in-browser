// V2 harness entry point (typed port of benchmarks/mvp1/run_v2.mjs; the JS harness stays as the archived provenance of PR #8 data).
// usage: node dist/run-v2.js --chrome <exe> --pyright <dir> --mode <mode> --cycles <n> --out <file.json> [--headed]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.js";
import { type CollectedEvent, startCollector } from "./collector.js";
import { Disposer } from "./disposer.js";
import type { ProbeConfig } from "./probe-config.js";
import { type Runner, type Sample, takeSample } from "./sampler.js";
import { type MeasurementV1, MODES, type Mode, SCHEMA_VERSION, validateMeasurement } from "./schema.js";
import { DEFAULT_SETTLE, waitSettled } from "./settle.js";

interface Args {
  chrome: string;
  pyright: string;
  mode: Mode;
  cycles: number;
  out: string;
  headed: boolean;
  timeoutMs: number;
}

function parseArgs(argv: readonly string[]): Args {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const need = (flag: string): string => {
    const v = get(flag);
    if (v === undefined) throw new Error(`missing ${flag}`);
    return v;
  };
  const mode = need("--mode") as Mode;
  if (!MODES.includes(mode)) throw new Error(`unknown --mode ${mode}`);
  const cycles = Number(need("--cycles"));
  if (!Number.isInteger(cycles) || cycles < 1) throw new Error("--cycles must be a positive integer");
  return {
    chrome:
      get("--chrome") ??
      process.env["CHROME_PATH"] ??
      (() => {
        throw new Error("missing --chrome or CHROME_PATH");
      })(),
    pyright: need("--pyright"),
    mode,
    cycles,
    out: need("--out"),
    headed: argv.includes("--headed"),
    timeoutMs: Number(get("--timeout-ms") ?? 200_000 + (cycles + 2) * 90_000),
  };
}

const realRunner: Runner = {
  ps: () => execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }),
  footprint: (pid) =>
    execFileSync("footprint", ["-p", String(pid)], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }),
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  now: () => performance.now(),
};

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "..");
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const tryExec = (cmd: string, args: string[]): string => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
};

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const disposer = new Disposer();
  const samples: Sample[] = [];
  const pendingPost: Promise<void>[] = [];
  let settleOutcome = { settled: false, unreliableSamples: 0 };
  let settleDone = false;
  let outcome: MeasurementV1["outcome"] = "timeout";
  let errorMessage: string | undefined;
  const origin = realRunner.now();
  const mark = (name: string, cycle: number): Sample => {
    const s = takeSample(realRunner, browserPid, name, cycle, origin);
    samples.push(s);
    return s;
  };
  let browserPid = -1;
  let finish: () => void = () => undefined;
  const finished = new Promise<void>((r) => (finish = r));

  try {
    const extDir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-v2-ext-"));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-v2-prof-"));
    disposer.add("remove temp dirs", () => {
      fs.rmSync(extDir, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    });
    for (const f of ["sw.js", "off.js"])
      fs.copyFileSync(path.join(pkgRoot, "dist", "probe", "probe", f), path.join(extDir, f));
    for (const f of ["manifest.json", "off.html"])
      fs.copyFileSync(path.join(pkgRoot, "static", f), path.join(extDir, f));
    fs.cpSync(args.pyright, path.join(extDir, "pyright"), { recursive: true });
    const workerPath = path.join(args.pyright, "worker.js");
    const pyrightBuild = fs.existsSync(workerPath)
      ? `sha256:${createHash("sha256").update(fs.readFileSync(workerPath)).digest("hex").slice(0, 16)}`
      : "unknown";

    const collector = await startCollector({
      config: { port: 0, mode: args.mode, cycles: args.cycles } satisfies ProbeConfig,
      now: () => performance.now(),
      unrecorded: ["ready"],
      handlers: {
        installed: () => {
          void waitSettled(
            {
              sample: () => {
                const s = mark("settle", 0);
                return s.failedCount > 0 ? null : s.mb;
              },
              sleep,
              now: () => performance.now(),
            },
            DEFAULT_SETTLE,
            10_000,
          ).then((r) => {
            mark("baseline_settled", 0);
            settleOutcome = { settled: r.settled, unreliableSamples: r.unreliableSamples };
            settleDone = true;
          });
        },
        ready: () => (settleDone ? "yes" : "no"),
        cycle_start: (ev: CollectedEvent) => void mark("pre", ev.cycle),
        created: (ev: CollectedEvent) => void mark("loaded", ev.cycle),
        analysis_mid: (ev: CollectedEvent) => void mark("peak", ev.cycle),
        closed: (ev: CollectedEvent) => {
          for (const s of [0, 10, 20, 30, 45])
            pendingPost.push(sleep(s * 1000).then(() => void mark(`post_+${s}s`, ev.cycle)));
        },
        finished: () => void finish(),
      },
    });
    disposer.add("close collector", () => collector.close());
    // The extension reads its port from config.json; the collector's port is only known now.
    fs.writeFileSync(
      path.join(extDir, "config.json"),
      JSON.stringify({ port: collector.port, mode: args.mode, cycles: args.cycles } satisfies ProbeConfig),
    );

    const browser = launchBrowser(args.chrome, [
      ...(args.headed ? [] : ["--headless=new"]),
      `--user-data-dir=${profile}`,
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      "--no-first-run",
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      "about:blank",
    ]);
    browserPid = browser.pid;
    disposer.add("terminate browser tree", () => browser.terminateTree(5000));
    const onSigint = (): void => {
      errorMessage = "interrupted";
      outcome = "error";
      finish();
    };
    process.once("SIGINT", onSigint);
    disposer.add("remove SIGINT handler", () => void process.removeListener("SIGINT", onSigint));

    const timer = setTimeout(() => finish(), args.timeoutMs);
    disposer.add("clear timeout", () => clearTimeout(timer));
    await finished;
    if (errorMessage === undefined) {
      await Promise.all(pendingPost); // let every scheduled post-close sample complete before judging
      outcome = collector.events.some((e) => e.name === "finished") ? "complete" : "timeout";
    }
    if (collector.handlerErrors.length > 0) {
      outcome = "error";
      errorMessage = `${collector.handlerErrors.length} collector handler error(s): ${String(collector.handlerErrors[0]?.error)}`;
    }

    const failures = await disposer.disposeAll();
    const m: MeasurementV1 = {
      schemaVersion: SCHEMA_VERSION,
      mode: args.mode,
      cycles: args.cycles,
      headed: args.headed,
      outcome,
      ...(errorMessage === undefined ? {} : { error: errorMessage }),
      provenance: {
        harness: "@codebax/bench run-v2.ts",
        gitCommit: tryExec("git", ["-C", pkgRoot, "rev-parse", "HEAD"]),
        chromeVersion: tryExec(args.chrome, ["--version"]),
        pyrightBuild,
        nodeVersion: process.version,
        host: {
          arch: os.arch(),
          cpu: os.cpus()[0]?.model ?? "unknown",
          cores: os.cpus().length,
          memGb: Math.round(os.totalmem() / 2 ** 30),
          os: tryExec("sw_vers", ["-productVersion"]),
        },
      },
      settle: settleOutcome,
      events: collector.events,
      samples,
      cleanupFailures: failures.map((f) => ({
        label: f.label,
        message: f.error instanceof Error ? f.error.message : String(f.error),
      })),
    };
    const problems = validateMeasurement(m);
    if (problems.length > 0) throw new Error(`produced invalid measurement: ${problems.join("; ")}`);
    fs.writeFileSync(args.out, `${JSON.stringify(m, null, 1)}\n`);
    return outcome === "complete" && failures.length === 0 ? 0 : 1;
  } catch (e) {
    const failures = await disposer.disposeAll();
    console.error(
      "run failed:",
      e instanceof Error ? e.message : e,
      failures.length > 0 ? `(+${failures.length} cleanup failures)` : "",
    );
    return 2;
  }
}

process.exitCode = await main();
