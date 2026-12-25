// CIB-220 CB03-T04: the post-merge aggregate decision for the real-Chrome run on main (offline, pure).
//
// What this is: one function from RECORDS the caller already read (the workflow run, its jobs, the parsed report.json receipt) to one
// decision about ONE candidate commit: PASS, FAIL or NOT_VERIFIED. It reads nothing, runs nothing and calls nothing; it never dispatches,
// labels, merges or promotes. The caller (a future aggregate job) reads GitHub, passes the records in, and uses `passes(result)` as the
// only way to turn the decision into a green status.
//
// What this is NOT: a live run. A result only says the supplied records are consistent and passing for the named commit
// (`result.assurance`). A synthetic fixture passing here is not evidence that a real Chrome run happened; that evidence is the run's own
// jobs and report.json, which this function re-checks rather than trusts a summary of.
//
// Fail-closed rules (each tested; nothing here can throw on bad input, it returns NOT_VERIFIED instead):
//   - the candidate must be a full lowercase 40-hex SHA, and the run and EVERY job must carry exactly that head SHA;
//   - the run must be the expected workflow (name and path), one of the expected events (a pull_request or manual run is never a main run),
//     on the expected branch (`expected.branch`, e.g. main) and in the expected repository, with the head repository the same one (no fork);
//   - the run must be completed, and every required job must be present exactly once, completed with `success`; failure, cancelled,
//     timed_out, action_required, stale, neutral and an unexpected `skipped` are FAIL, a missing, duplicated or unfinished one is not a pass;
//   - a job that is neither required nor the aggregate itself must not have failed or been cancelled either;
//   - the report receipt must be schema 1 with verdict PASS, at least one assertion, every assertion PASS with a unique id, no failed
//     assertion listed, and it must have been produced for the same candidate SHA (the report does not carry its own head; the caller names it).
// Records are read as plain data: accessors, prototypes other than Object/Array and non-string identifiers make the input NOT_VERIFIED.

export const STATUS = Object.freeze({ PASS: "PASS", FAIL: "FAIL", NOT_VERIFIED: "NOT_VERIFIED" });
export const ASSURANCE = "records supplied by the caller; not itself a live run";
export const REPORT_SCHEMA = 1;

const SHA40 = /^[0-9a-f]{40}$/;
const FAILED_CONCLUSIONS = new Set([
  "failure",
  "cancelled",
  "timed_out",
  "action_required",
  "stale",
  "neutral",
  "skipped",
]);
const KNOWN_CONCLUSIONS = new Set(["success", ...FAILED_CONCLUSIONS]);

const isPlain = (x) =>
  typeof x === "object" && x !== null && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
const isList = (x) => Array.isArray(x) && Object.getPrototypeOf(x) === Array.prototype;
const isText = (x) => typeof x === "string" && x.length > 0 && x.length <= 200;
const shown = (x) => JSON.stringify(typeof x === "string" ? x.slice(0, 80) : typeof x);

/** The data property `key` of a plain object, or undefined when it is absent or an accessor (never invokes a getter). */
function own(o, key) {
  if (!isPlain(o)) return undefined;
  const d = Object.getOwnPropertyDescriptor(o, key);
  return d && "value" in d ? d.value : undefined;
}

function elements(list) {
  if (!isList(list)) return null;
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const d = Object.getOwnPropertyDescriptor(list, String(i));
    if (!d || !("value" in d)) return null;
    out.push(d.value);
  }
  return out;
}

const ISSUED = new WeakSet();

function result(status, reasons, extra = {}) {
  const r = Object.freeze({ status, reasons: Object.freeze([...reasons]), assurance: ASSURANCE, ...extra });
  ISSUED.add(r);
  return r;
}

/** The only way to turn a decision into a green status: a result object this module issued whose status is exactly PASS (a lookalike is not). */
export function passes(r) {
  return typeof r === "object" && r !== null && ISSUED.has(r) && r.status === STATUS.PASS;
}

function checkExpected(expected, problems) {
  const workflow = own(expected, "workflow");
  const path = own(expected, "workflowPath");
  const events = elements(own(expected, "events"));
  const required = elements(own(expected, "requiredJobs"));
  const aggregateJob = own(expected, "aggregateJob");
  const branch = own(expected, "branch");
  const repository = own(expected, "repository");
  const allowedSkipped =
    own(expected, "allowedSkippedJobs") === undefined ? [] : elements(own(expected, "allowedSkippedJobs"));
  const bad = [];
  if (!isText(workflow)) bad.push("expected.workflow");
  if (!isText(path)) bad.push("expected.workflowPath");
  if (!events || events.length === 0 || !events.every(isText)) bad.push("expected.events");
  if (!required || required.length === 0 || !required.every(isText) || new Set(required).size !== required.length) {
    bad.push("expected.requiredJobs");
  }
  if (!isText(aggregateJob)) bad.push("expected.aggregateJob");
  if (!isText(branch)) bad.push("expected.branch");
  if (!isText(repository)) bad.push("expected.repository");
  if (!allowedSkipped?.every(isText)) bad.push("expected.allowedSkippedJobs");
  if (required && aggregateJob && required.includes(aggregateJob)) bad.push("expected.aggregateJob is also required");
  if (bad.length) {
    problems.push(`the expectation is malformed: ${bad.join(", ")}`);
    return null;
  }
  return { workflow, path, events, required, aggregateJob, allowedSkipped, branch, repository };
}

function checkRun(run, candidate, exp, fails, unknowns) {
  if (!isPlain(run)) {
    unknowns.push("the workflow run record is missing or malformed");
    return undefined;
  }
  const id = own(run, "id");
  if (!(Number.isSafeInteger(id) && id > 0)) unknowns.push("the workflow run has no valid id");
  if (own(run, "name") !== exp.workflow) fails.push(`the run is not the ${shown(exp.workflow)} workflow`);
  if (own(run, "path") !== exp.path) fails.push(`the run is not from the expected workflow file`);
  if (!exp.events.includes(own(run, "event")))
    fails.push(`the run event ${shown(own(run, "event"))} is not one of the expected main events`);
  const branch = own(run, "headBranch");
  if (!isText(branch)) unknowns.push("the workflow run does not name its branch");
  else if (branch !== exp.branch) fails.push(`the run was on branch ${shown(branch)}, not the expected branch`);
  for (const [field, what] of [
    ["repository", "repository"],
    ["headRepository", "head repository"],
  ]) {
    const repo = own(run, field);
    if (!isText(repo)) unknowns.push(`the workflow run does not name its ${what}`);
    else if (repo !== exp.repository) fails.push(`the run ${what} is not the expected repository`);
  }
  const head = own(run, "headSha");
  if (!(typeof head === "string" && SHA40.test(head))) unknowns.push("the workflow run has no valid head SHA");
  else if (head !== candidate) fails.push("the workflow run was for a different commit than the candidate");
  const status = own(run, "status");
  if (status !== "completed") unknowns.push(`the workflow run is not completed (${shown(status)})`);
  return id;
}

function checkJobs(jobsRaw, runId, candidate, exp, fails, unknowns) {
  const jobs = elements(jobsRaw);
  if (!jobs?.every(isPlain)) return unknowns.push("the job list is missing or malformed");
  const byName = new Map();
  for (const j of jobs) {
    const name = own(j, "name");
    if (!isText(name)) return unknowns.push("a job has no valid name");
    byName.set(name, [...(byName.get(name) ?? []), j]);
  }
  for (const [name, list] of byName) {
    for (const j of list) {
      const head = own(j, "headSha");
      if (!(typeof head === "string" && SHA40.test(head))) unknowns.push(`job ${shown(name)} has no valid head SHA`);
      else if (head !== candidate) fails.push(`job ${shown(name)} ran for a different commit than the candidate`);
      if (Number.isSafeInteger(runId) && own(j, "runId") !== runId)
        fails.push(`job ${shown(name)} belongs to a different run`);
    }
  }
  const verdictOf = (name, j, required) => {
    const status = own(j, "status");
    const conclusion = own(j, "conclusion");
    if (status !== "completed") return unknowns.push(`job ${shown(name)} is not completed (${shown(status)})`);
    if (conclusion === "success") return;
    if (conclusion === "skipped" && exp.allowedSkipped.includes(name)) return;
    if (!KNOWN_CONCLUSIONS.has(conclusion)) return unknowns.push(`job ${shown(name)} has an unknown conclusion`);
    if (required || conclusion !== "skipped") {
      fails.push(`job ${shown(name)} ended ${conclusion}${conclusion === "skipped" ? " (an unexpected skip)" : ""}`);
    }
  };
  for (const name of exp.required) {
    const list = byName.get(name);
    if (!list) fails.push(`required job ${shown(name)} is missing`);
    else if (list.length !== 1) fails.push(`required job ${shown(name)} appears ${list.length} times`);
    else verdictOf(name, list[0], true);
  }
  for (const [name, list] of byName) {
    if (exp.required.includes(name) || name === exp.aggregateJob) continue;
    for (const j of list) verdictOf(name, j, false);
  }
}

function checkReport(report, reportHeadSha, reportRunId, runId, candidate, fails, unknowns) {
  if (!isPlain(report)) return unknowns.push("the report.json receipt is missing or malformed");
  if (own(report, "schema") !== REPORT_SCHEMA) unknowns.push("the report receipt has an unexpected schema");
  if (!(typeof reportHeadSha === "string" && SHA40.test(reportHeadSha)))
    unknowns.push("the report receipt is not tied to a head SHA");
  else if (reportHeadSha !== candidate)
    fails.push("the report receipt was produced for a different commit than the candidate");
  if (!(Number.isSafeInteger(reportRunId) && reportRunId > 0))
    unknowns.push("the report receipt is not tied to a workflow run id");
  else if (Number.isSafeInteger(runId) && reportRunId !== runId)
    fails.push("the report receipt came from a different workflow run");
  const assertions = elements(own(report, "assertions"));
  if (!assertions || assertions.length === 0 || !assertions.every(isPlain)) {
    return unknowns.push("the report receipt has no assertions");
  }
  const ids = assertions.map((a) => own(a, "id"));
  if (!ids.every(isText) || new Set(ids).size !== ids.length)
    unknowns.push("the report assertions have missing or duplicate ids");
  const notPass = assertions.filter((a) => own(a, "result") !== "PASS");
  if (notPass.length) fails.push(`${notPass.length} report assertion(s) did not PASS`);
  const failedList = own(report, "failedAssertions");
  if (failedList !== undefined && !(isList(failedList) && failedList.length === 0))
    fails.push("the report lists failed assertions");
  const verdict = own(report, "verdict");
  if (verdict !== "PASS") fails.push(`the report verdict is ${shown(verdict)}, not PASS`);
}

/**
 * The caller names reportHeadSha and reportRunId from the artifact's own metadata (not from the report body) and must itself confirm that
 * candidateSha is reachable from the expected branch; this function only checks the run says it was on that branch and repository.
 * @param {{candidateSha: string, expected: object, run: object, jobs: object[], report: object|null, reportHeadSha: string, reportRunId: number}} input
 * @returns {Readonly<{status: string, reasons: readonly string[], assurance: string, candidateSha?: string}>}
 */
export function aggregatePostMerge(input) {
  const fails = [];
  const unknowns = [];
  try {
    if (!isPlain(input)) return result(STATUS.NOT_VERIFIED, ["the input is not a record"]);
    const candidate = own(input, "candidateSha");
    if (!(typeof candidate === "string" && SHA40.test(candidate))) {
      return result(STATUS.NOT_VERIFIED, ["the candidate is not a full lowercase 40-hex commit SHA"]);
    }
    const exp = checkExpected(own(input, "expected"), unknowns);
    if (!exp) return result(STATUS.NOT_VERIFIED, unknowns, { candidateSha: candidate });
    const runId = checkRun(own(input, "run"), candidate, exp, fails, unknowns);
    checkJobs(own(input, "jobs"), runId, candidate, exp, fails, unknowns);
    checkReport(
      own(input, "report"),
      own(input, "reportHeadSha"),
      own(input, "reportRunId"),
      runId,
      candidate,
      fails,
      unknowns,
    );
  } catch {
    return result(STATUS.NOT_VERIFIED, ["the input could not be read safely"]);
  }
  const candidateSha = own(input, "candidateSha");
  if (fails.length) return result(STATUS.FAIL, [...fails, ...unknowns], { candidateSha });
  if (unknowns.length) return result(STATUS.NOT_VERIFIED, unknowns, { candidateSha });
  return result(STATUS.PASS, ["every required job and the report receipt passed for the candidate commit"], {
    candidateSha,
  });
}
