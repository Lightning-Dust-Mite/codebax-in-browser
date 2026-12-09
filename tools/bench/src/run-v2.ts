// V2 harness entry point (typed port of benchmarks/mvp1/run_v2.mjs; the JS harness stays as the archived provenance of PR #8 data).
// usage: node dist/run-v2.js --chrome <exe> --pyright <dir> --mode <mode> --cycles <n> --out <file.json> [--headed] [--timeout-ms n]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Args, parseArgs } from "./args.js";
import { launchBrowser } from "./browser.js";
import { type CollectedEvent, startCollector } from "./collector.js";
import { Disposer } from "./disposer.js";
import { computeOutcome } from "./outcome.js";
import type { ProbeConfig } from "./probe-config.js";
import { isReliable, type Runner, type Sample, takeSample } from "./sampler.js";
import { type MeasurementV1, SCHEMA_VERSION, validateMeasurement } from "./schema.js";
import { DEFAULT_SETTLE, waitSettled } from "./settle.js";
import { createStartupGate, type StartupGate } from "./startup-watchdog.js";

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
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EPERM"; // exists but not ours
    }
  },
  now: () => performance.now(),
};

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "..");
const tryExec = (cmd: string, args: string[]): string => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
};
const POST_OFFSETS_S = [0, 10, 20, 30, 45] as const;

async function main(args: Args): Promise<number> {
  const disposer = new Disposer();
  const samples: Sample[] = [];
  const sampleErrors: string[] = [];
  const postDone: Promise<void>[] = [];
  const timers = new Set<NodeJS.Timeout>();
  let settleOutcome = { settled: false, unreliableSamples: 0 };
  let settleDone = false;
  let abortReason: string | undefined;
  let browserPid = -1;
  const origin = realRunner.now();

  let release: () => void = () => undefined;
  const stop = new Promise<void>((r) => (release = r)); // resolves on finished, abort, timeout, handler error or browser exit
  let haltAll: () => void = () => undefined;
  const halted = new Promise<void>((r) => (haltAll = r)); // resolves on abort or timeout only: stops sleeps and sampling
  let stopped = false;
  const halt = (): void => {
    stopped = true;
    haltAll();
    release();
  };
  const abort = (reason: string): void => {
    if (abortReason === undefined) abortReason = reason;
    halt();
  };
  /** Samples unless aborted; a throwing sampler is recorded and aborts the run instead of crashing it. */
  const mark = (name: string, cycle: number): Sample | undefined => {
    if (stopped || browserPid < 0) return undefined;
    try {
      const s = takeSample(realRunner, browserPid, name, cycle, origin);
      samples.push(s);
      return s;
    } catch (e) {
      sampleErrors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
      abort(`sampling failed at ${name}`);
      return undefined;
    }
  };
  const delay = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(() => {
        timers.delete(t);
        resolve();
      }, ms);
      timers.add(t);
      void halted.then(() => {
        clearTimeout(t);
        timers.delete(t);
        resolve();
      });
    });

  let collectorEvents: readonly CollectedEvent[] = [];
  let handlerErrors: readonly { name: string; error: unknown }[] = [];
  let finishedSeen = false;
  let startupGate: StartupGate | undefined;
  let pyrightBuild = "unknown";
  let failureText: string | undefined;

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
    if (fs.existsSync(workerPath))
      pyrightBuild = `sha256:${createHash("sha256").update(fs.readFileSync(workerPath)).digest("hex").slice(0, 16)}`;

    const collector = await startCollector({
      config: { port: 0, mode: args.mode, cycles: args.cycles } satisfies ProbeConfig,
      now: () => performance.now(),
      unrecorded: ["ready"],
      onError: (name) => abort(`collector handler failed for ${name}`),
      handlers: {
        installed: () => {
          startupGate?.onInstalled();
          void waitSettled(
            {
              sample: () => {
                const s = mark("settle", 0);
                return s !== undefined && isReliable(s) ? s.mb : null;
              },
              sleep: delay,
              now: () => performance.now(),
            },
            DEFAULT_SETTLE,
            10_000,
          )
            .then((r) => {
              mark("baseline_settled", 0);
              settleOutcome = { settled: r.settled, unreliableSamples: r.unreliableSamples };
              settleDone = true;
            })
            .catch((e: unknown) => {
              sampleErrors.push(`settle: ${e instanceof Error ? e.message : String(e)}`);
              abort("settle failed");
            });
          return undefined;
        },
        ready: () => (settleDone ? "yes" : "no"),
        probe_error: (ev: CollectedEvent) => {
          abort(`probe error in ${ev.params["where"] ?? "?"}: ${ev.params["msg"] ?? ""}`);
          return undefined;
        },
        cycle_start: (ev: CollectedEvent) => void mark("pre", ev.cycle),
        created: (ev: CollectedEvent) => void mark("loaded", ev.cycle),
        analysis_mid: (ev: CollectedEvent) => void mark("peak", ev.cycle),
        closed: (ev: CollectedEvent) => {
          for (const s of POST_OFFSETS_S) postDone.push(delay(s * 1000).then(() => void mark(`post_+${s}s`, ev.cycle)));
          return undefined;
        },
        finished: () => {
          finishedSeen = true;
          release();
          return undefined;
        },
      },
    });
    disposer.add("close collector", () => collector.close());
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
    void browser.exited.then((code) => {
      if (!finishedSeen && !stopped) abort(`browser exited early (code ${String(code)})`);
    });
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const handlers = signals.map((sig) => {
      const h = (): void => abort(`interrupted by ${sig}`);
      process.once(sig, h);
      return [sig, h] as const;
    });
    disposer.add("remove signal handlers", () => {
      for (const [sig, h] of handlers) process.removeListener(sig, h);
    });
    startupGate = createStartupGate(abort);
    disposer.add("disarm startup watchdog", () => startupGate?.disarm());
    const overall = setTimeout(halt, args.timeoutMs);
    disposer.add("clear timeout", () => clearTimeout(overall));

    await stop;
    // After `finished`, let every scheduled post-close sample complete (an abort resolves these early).
    await Promise.all(postDone);
    collectorEvents = [...collector.events];
    handlerErrors = [...collector.handlerErrors];
  } catch (e) {
    failureText = e instanceof Error ? e.message : String(e);
    abort(`harness error: ${failureText}`);
  }

  for (const t of timers) clearTimeout(t);
  const cleanupFailures = (await disposer.disposeAll()).map((f) => ({
    label: f.label,
    message: f.error instanceof Error ? f.error.message : String(f.error),
  }));
  const decided = computeOutcome({
    finished: finishedSeen,
    abortReason,
    handlerErrors,
    sampleErrors,
    cleanupFailures: cleanupFailures.length,
  });
  const m: MeasurementV1 = {
    schemaVersion: SCHEMA_VERSION,
    mode: args.mode,
    cycles: args.cycles,
    headed: args.headed,
    outcome: decided.outcome,
    ...(decided.error === undefined ? {} : { error: decided.error }),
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
    events: collectorEvents,
    samples,
    cleanupFailures,
  };
  const problems = validateMeasurement(m);
  if (problems.length > 0) {
    // Still keep whatever was measured, marked as an error, so partial data is never lost.
    const failed: MeasurementV1 = {
      ...m,
      outcome: "error",
      error: `produced invalid measurement: ${problems.join("; ")}`,
    };
    fs.writeFileSync(args.out, `${JSON.stringify(failed, null, 1)}\n`);
    console.error(failed.error);
    return 2;
  }
  fs.writeFileSync(args.out, `${JSON.stringify(m, null, 1)}\n`);
  if (decided.exitCode !== 0)
    console.error(
      `run ended with outcome ${decided.outcome}${decided.error === undefined ? "" : `: ${decided.error}`}`,
    );
  return decided.exitCode;
}

let code: number;
try {
  code = await main(parseArgs(process.argv.slice(2), process.env));
} catch (e) {
  console.error("run failed:", e instanceof Error ? e.message : e);
  code = 2;
}
process.exitCode = code;
