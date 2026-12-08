// CIB-152: turn the raw results of one Firefox run mode (tools/firefox-e2e/run.mjs) into labelled checks. Pure, so the verdict rules are
// unit-tested (harness.test.mjs). Labels: PASS, FAIL, NOT_RUN. A check whose input is missing is NOT_RUN, never PASS.

const check = (name, result, detail) => ({ name, result, detail });
const isComplete = (r) => r?.type === "result" && r?.status === "complete";

/** A job record survived when it finished in the event page instance that started it. */
function survived(job) {
  const rec = job?.status?.record;
  return rec?.state === "done" && rec.startedBoot === rec.doneBoot && rec.analyses > 0;
}

export function judgeMode(mode) {
  const checks = [];
  const probe = mode?.probe;
  if (probe === undefined) checks.push(check("ts-analysis-in-worker", "NOT_RUN", "no probe result"));
  else {
    checks.push(
      check(
        "ts-analysis-in-worker",
        isComplete(probe.ts) && isComplete(probe.tsWarm) ? "PASS" : "FAIL",
        `cold ${JSON.stringify(probe.ts)}; warm ${JSON.stringify(probe.tsWarm)}`,
      ),
    );
    checks.push(
      check(
        "no-csp-violation-or-worker-error",
        (probe.violations ?? []).length === 0 && (probe.workerErrors ?? []).length === 0 ? "PASS" : "FAIL",
        `event-page securitypolicyviolation events ${JSON.stringify(probe.violations)}; worker errors ${JSON.stringify(probe.workerErrors)}`,
      ),
    );
    checks.push(
      mode.engineIncluded === true
        ? check(
            "python-nested-worker",
            probe.python?.type === "result" &&
              ["complete", "partial"].includes(probe.python?.status) &&
              (probe.python?.coverage?.indexed ?? 0) >= 1
              ? "PASS"
              : "FAIL",
            JSON.stringify(probe.python),
          )
        : check("python-nested-worker", "NOT_RUN", `no engine in the build; reply ${JSON.stringify(probe.python)}`),
    );
  }
  const on = mode?.jobs?.keepAlive;
  if (on === undefined) checks.push(check("job-with-keep-alive-survives", "NOT_RUN", "not run"));
  else {
    const rec = on.status?.record;
    const allComplete =
      rec !== undefined && rec !== null && Object.keys(rec.counts ?? {}).every((k) => k === "result:complete");
    checks.push(
      check(
        "job-with-keep-alive-survives",
        survived(on) && allComplete && rec.elapsedMs >= on.ms ? "PASS" : "FAIL",
        JSON.stringify({ ms: on.ms, record: rec, bootAfter: on.status?.bootId }),
      ),
    );
  }
  const off = mode?.jobs?.noKeepAlive;
  if (off === undefined) checks.push(check("control-without-keep-alive-is-unloaded", "NOT_RUN", "not run"));
  else {
    const rec = off.status?.record;
    const unloaded = rec?.state === "running" && off.status?.bootId !== rec.startedBoot;
    checks.push(
      check(
        "control-without-keep-alive-is-unloaded",
        unloaded ? "PASS" : "FAIL",
        JSON.stringify({ ms: off.ms, record: rec, bootAfter: off.status?.bootId }),
      ),
    );
  }
  const ran = checks.filter((c) => c.result !== "NOT_RUN");
  return { checks, pass: ran.length > 0 && ran.every((c) => c.result === "PASS") };
}
