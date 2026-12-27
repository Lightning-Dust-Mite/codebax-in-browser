// Synthetic fixtures only: these tests feed hand-built records to the pure aggregate decision. They prove the decision rules, not that any
// real Chrome run happened. Nothing here reads a file, calls GitHub or starts a browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ASSURANCE, aggregatePostMerge, passes, STATUS } from "./postMergeAggregate.mjs";

const CAND = "a".repeat(40);
const OTHER = "b".repeat(40);

const expected = () => ({
  workflow: "chrome-e2e",
  workflowPath: ".github/workflows/chrome-e2e.yml",
  events: ["push", "schedule"],
  requiredJobs: ["real-chrome", "report-receipt"],
  branch: "main",
  repository: "Lightning-Dust-Mite/codebax-in-browser",
});
const job = (name, over = {}) => ({
  name,
  status: "completed",
  conclusion: "success",
  headSha: CAND,
  runId: 42,
  runAttempt: 1,
  ...over,
});
const provenance = (over = {}) => ({
  headSha: CAND,
  runId: "42",
  runAttempt: "1",
  repository: "Lightning-Dust-Mite/codebax-in-browser",
  event: "push",
  ...over,
});
const report = (over = {}) => ({
  schema: 1,
  provenance: provenance(),
  verdict: "PASS",
  assertions: [
    { id: "shards-decode", result: "PASS" },
    { id: "csp-clean", result: "PASS" },
  ],
  failedAssertions: [],
  ...over,
});
const good = () => ({
  candidateSha: CAND,
  observerRunId: 99,
  expected: expected(),
  run: {
    id: 42,
    runAttempt: 1,
    name: "chrome-e2e",
    path: ".github/workflows/chrome-e2e.yml",
    event: "push",
    headSha: CAND,
    status: "completed",
    conclusion: "success",
    headBranch: "main",
    repository: "Lightning-Dust-Mite/codebax-in-browser",
    headRepository: "Lightning-Dust-Mite/codebax-in-browser",
  },
  jobs: [job("real-chrome"), job("report-receipt")],
  report: report(),
});
const withChange = (fn) => {
  const x = good();
  fn(x);
  return x;
};
const decide = (x) => aggregatePostMerge(x);

test("the control: a main run with every required job green and a passing receipt for the candidate passes", () => {
  const r = decide(good());
  assert.deepEqual([r.status, passes(r), r.candidateSha, r.assurance], [STATUS.PASS, true, CAND, ASSURANCE]);
});

test("the result says it is built from supplied records, not a live run", () => {
  assert.match(decide(good()).assurance, /not itself a live run/);
});

// ---- required jobs --------------------------------------------------------------------------------------------------------------
for (const conclusion of ["failure", "cancelled", "timed_out", "action_required", "stale", "neutral", "skipped"]) {
  test(`a required job that ended ${conclusion} fails the aggregate`, () => {
    const r = decide(withChange((x) => (x.jobs[0] = job("real-chrome", { conclusion }))));
    assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
    assert.match(r.reasons.join(" "), new RegExp(conclusion));
  });
}

test("a skipped required job is an unexpected skip and names itself; no expectation can excuse it", () => {
  const skipped = withChange((x) => (x.jobs[1] = job("report-receipt", { conclusion: "skipped" })));
  assert.match(decide(skipped).reasons.join(" "), /unexpected skip/);
  skipped.expected.allowedSkippedJobs = ["report-receipt"];
  assert.equal(passes(decide(skipped)), false);
});

test("a missing required job fails and is named", () => {
  const r = decide(withChange((x) => x.jobs.splice(1, 1)));
  assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
  assert.match(r.reasons.join(" "), /required job "report-receipt" is missing/);
});

test("a duplicated required job is not a pass", () => {
  const r = decide(withChange((x) => x.jobs.push(job("real-chrome"))));
  assert.equal(passes(r), false);
  assert.match(r.reasons.join(" "), /appears 2 times/);
});

test("a required job that has not completed is not a pass", () => {
  const r = decide(withChange((x) => (x.jobs[0] = job("real-chrome", { status: "in_progress", conclusion: null }))));
  assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false]);
});

test("a failed or cancelled job that is not required also fails; a skipped extra one does not", () => {
  for (const conclusion of ["failure", "cancelled"]) {
    const r = decide(withChange((x) => x.jobs.push(job("lint", { conclusion }))));
    assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
  }
  assert.equal(decide(withChange((x) => x.jobs.push(job("optional", { conclusion: "skipped" })))).status, STATUS.PASS);
});

// ---- a distinct, terminal, successful producer run (never the observer's own run) -------------------------------------------------
test("the observer's own in-progress run is never the checked producer", () => {
  const own = decide(withChange((x) => Object.assign(x.run, { id: 99, status: "in_progress", conclusion: null })));
  assert.deepEqual([own.status, passes(own)], [STATUS.FAIL, false]);
  assert.match(own.reasons.join(" "), /observer's own run/);
  // even a completed, successful run that is the observer's own run is not a distinct producer
  const same = decide(
    withChange((x) => {
      x.run.id = 99;
      for (const j of x.jobs) j.runId = 99;
      x.report.provenance.runId = "99";
    }),
  );
  assert.deepEqual([same.status, passes(same)], [STATUS.FAIL, false]);
});

test("an observer job that is still running among the producer's jobs cannot pass", () => {
  const r = decide(
    withChange((x) => x.jobs.push(job("post-merge-aggregate", { status: "in_progress", conclusion: null, runId: 99 }))),
  );
  assert.equal(passes(r), false);
  assert.match(r.reasons.join(" "), /different run/);
});

test("a producer run that is not terminal is not a pass", () => {
  for (const status of ["in_progress", "queued", undefined, null]) {
    const r = decide(withChange((x) => Object.assign(x.run, { status, conclusion: null })));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false]);
  }
});

test("a completed producer run that failed or was cancelled fails even when every job row and the receipt look green", () => {
  for (const conclusion of [
    "failure",
    "cancelled",
    "timed_out",
    "skipped",
    "neutral",
    "action_required",
    null,
    undefined,
  ]) {
    const r = decide(withChange((x) => (x.run.conclusion = conclusion)));
    assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
    assert.match(r.reasons.join(" "), /not success/);
  }
});

test("the observer run id must be named and valid", () => {
  for (const id of [undefined, null, 0, -1, "", "abc", 4.5]) {
    const r = decide(withChange((x) => (x.observerRunId = id)));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false]);
  }
  assert.equal(decide(withChange((x) => (x.observerRunId = "99"))).status, STATUS.PASS);
});

// ---- identity and head ----------------------------------------------------------------------------------------------------------
test("a run for a different commit than the candidate cannot pass", () => {
  const r = decide(withChange((x) => (x.run.headSha = OTHER)));
  assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
  assert.match(r.reasons.join(" "), /different commit/);
});

test("a job that ran for a different commit cannot pass, even with a green conclusion", () => {
  const r = decide(withChange((x) => (x.jobs[0] = job("real-chrome", { headSha: OTHER }))));
  assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
});

test("a job from a different run cannot pass", () => {
  assert.equal(passes(decide(withChange((x) => (x.jobs[0] = job("real-chrome", { runId: 7 }))))), false);
});

test("rows and provenance from an older attempt of the same run and SHA are not evidence", () => {
  const second = (x) => {
    x.run.runAttempt = 2;
    for (const j of x.jobs) j.runAttempt = 2;
    x.report.provenance.runAttempt = "2";
  };
  assert.equal(decide(withChange(second)).status, STATUS.PASS);
  // the run is on attempt 2 but a job row is still the attempt-1 row
  const oldJob = decide(
    withChange((x) => {
      second(x);
      x.jobs[0].runAttempt = 1;
    }),
  );
  assert.deepEqual([oldJob.status, passes(oldJob)], [STATUS.FAIL, false]);
  assert.match(oldJob.reasons.join(" "), /different attempt/);
  // both attempts' rows are supplied: the older row fails and the duplicate is not a pass either
  const both = decide(
    withChange((x) => {
      second(x);
      x.jobs.push(job("real-chrome", { runAttempt: 1 }));
    }),
  );
  assert.deepEqual([both.status, passes(both)], [STATUS.FAIL, false]);
  // a report from attempt 1 completing attempt 2's evidence
  const oldReport = decide(
    withChange((x) => {
      second(x);
      x.report.provenance.runAttempt = "1";
    }),
  );
  assert.deepEqual([oldReport.status, passes(oldReport)], [STATUS.FAIL, false]);
  assert.match(oldReport.reasons.join(" "), /different attempt/);
});

test("a job row with no run attempt is not a pass", () => {
  for (const attempt of [undefined, null, 0, "1", 1.5]) {
    const r = decide(withChange((x) => (x.jobs[0].runAttempt = attempt)));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false]);
  }
});

test("the wrong workflow name, the wrong workflow file and a non-main event each fail", () => {
  for (const change of [
    (x) => (x.run.name = "other"),
    (x) => (x.run.path = ".github/workflows/other.yml"),
    (x) => (x.run.event = "pull_request"),
    (x) => (x.run.event = "workflow_dispatch"),
  ]) {
    const r = decide(withChange(change));
    assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
  }
});

test("a push run on another branch cannot pass, and a run that does not name its branch is not a pass", () => {
  for (const branch of ["feature", "main2", "refs/heads/main", "MAIN"]) {
    const r = decide(withChange((x) => (x.run.headBranch = branch)));
    assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
    assert.match(r.reasons.join(" "), /not the expected branch/);
  }
  for (const branch of [undefined, null, "", 5]) {
    const r = decide(withChange((x) => (x.run.headBranch = branch)));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false]);
  }
});

test("a run from another repository or a fork head cannot pass, and missing repository facts are not a pass", () => {
  for (const field of ["repository", "headRepository"]) {
    const r = decide(withChange((x) => (x.run[field] = "someone/fork")));
    assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
    assert.equal(passes(decide(withChange((x) => delete x.run[field]))), false);
  }
});

test("a scheduled main run is accepted when the expectation lists schedule", () => {
  const both = (x) => {
    x.run.event = "schedule";
    x.report.provenance.event = "schedule";
  };
  assert.equal(decide(withChange(both)).status, STATUS.PASS);
  // a run on schedule whose receipt claims push is a mismatch
  assert.equal(decide(withChange((x) => (x.run.event = "schedule"))).status, STATUS.FAIL);
});

test("an unfinished workflow run or one with no valid id is not a pass", () => {
  assert.equal(passes(decide(withChange((x) => (x.run.status = "in_progress")))), false);
  for (const id of [0, -1, 1.5, "42", null]) assert.equal(passes(decide(withChange((x) => (x.run.id = id)))), false);
});

test("the candidate must be a full lowercase 40-hex SHA", () => {
  for (const sha of ["", "a".repeat(39), "A".repeat(40), `${"a".repeat(39)}g`, `${CAND} `, null, 5]) {
    const r = decide(withChange((x) => (x.candidateSha = sha)));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false]);
  }
});

// ---- the report receipt ---------------------------------------------------------------------------------------------------------
test("a missing or malformed report receipt is not a pass", () => {
  for (const rep of [null, undefined, [], "PASS", 7])
    assert.equal(passes(decide(withChange((x) => (x.report = rep)))), false);
});

test("a report that says FAIL, or whose verdict is anything but PASS, fails", () => {
  for (const verdict of ["FAIL", "pass", "NOT_VERIFIED", null, undefined, true]) {
    assert.equal(passes(decide(withChange((x) => (x.report = report({ verdict }))))), false);
  }
});

test("a PASS verdict with one non-PASS assertion, an empty assertion list or listed failures cannot pass", () => {
  const r = decide(
    withChange(
      (x) =>
        (x.report = report({
          assertions: [
            { id: "a", result: "PASS" },
            { id: "b", result: "FAIL" },
          ],
        })),
    ),
  );
  assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
  assert.equal(passes(decide(withChange((x) => (x.report = report({ assertions: [] }))))), false);
  assert.equal(passes(decide(withChange((x) => (x.report = report({ failedAssertions: ["a"] }))))), false);
});

test("report assertions need unique non-empty ids", () => {
  const dup = [
    { id: "a", result: "PASS" },
    { id: "a", result: "PASS" },
  ];
  assert.equal(passes(decide(withChange((x) => (x.report = report({ assertions: dup }))))), false);
  assert.equal(
    passes(decide(withChange((x) => (x.report = report({ assertions: [{ id: "", result: "PASS" }] }))))),
    false,
  );
});

test("a wrong report schema is not a pass", () => {
  for (const schema of [0, 2, "1", undefined])
    assert.equal(passes(decide(withChange((x) => (x.report = report({ schema }))))), false);
});

test("the report must carry its own provenance; missing or malformed provenance is not a pass", () => {
  for (const prov of [undefined, null, "x", [], 5]) {
    const r = decide(withChange((x) => (x.report.provenance = prov)));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false]);
  }
  for (const field of ["headSha", "runId", "runAttempt", "repository", "event"]) {
    const r = decide(withChange((x) => delete x.report.provenance[field]));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false]);
  }
});

test("provenance for another commit, run, repository or event cannot pass even when the report says PASS", () => {
  const cases = [
    [{ headSha: OTHER }, /different commit/],
    [{ runId: "41" }, /different workflow run/],
    [{ repository: "someone/fork" }, /different repository/],
    [{ event: "pull_request" }, /event/],
    [{ event: "schedule" }, /event/],
  ];
  for (const [over, re] of cases) {
    const r = decide(withChange((x) => Object.assign(x.report.provenance, over)));
    assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
    assert.match(r.reasons.join(" "), re);
  }
});

test("run id and attempt in the provenance are normalised strictly: a canonical decimal string or a positive integer, nothing else", () => {
  for (const ok of ["42", 42])
    assert.equal(decide(withChange((x) => (x.report.provenance.runId = ok))).status, STATUS.PASS);
  for (const bad of [
    "042",
    "+42",
    " 42",
    "42 ",
    "4.2e1",
    "0x2a",
    "",
    "0",
    "-1",
    "42n",
    42.5,
    -42,
    0,
    null,
    true,
    {},
    ["42"],
  ]) {
    const r = decide(withChange((x) => (x.report.provenance.runId = bad)));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false], JSON.stringify(bad));
  }
  for (const bad of ["01", "1.0", " 1", "", "0", 0, null]) {
    const r = decide(withChange((x) => (x.report.provenance.runAttempt = bad)));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false], JSON.stringify(bad));
  }
});

// ---- the expectation, hostile input, and the decision's own integrity ----------------------------------------------------------
test("a malformed expectation is never a pass", () => {
  const changes = [
    (e) => (e.workflow = ""),
    (e) => (e.workflowPath = 5),
    (e) => (e.events = []),
    (e) => (e.requiredJobs = []),
    (e) => (e.requiredJobs = ["real-chrome", "real-chrome"]),
    (e) => (e.branch = ""),
    (e) => (e.repository = undefined),
  ];
  for (const change of changes) {
    const r = decide(withChange((x) => change(x.expected)));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false]);
  }
});

test("garbage input returns NOT_VERIFIED instead of throwing", () => {
  for (const input of [
    undefined,
    null,
    0,
    "x",
    [],
    () => {},
    {},
    { candidateSha: CAND },
    { ...good(), jobs: "no" },
    { ...good(), jobs: [null] },
  ]) {
    const r = decide(input);
    assert.equal(passes(r), false);
    assert.ok([STATUS.NOT_VERIFIED, STATUS.FAIL].includes(r.status));
  }
});

test("the echoed candidate is the one validated read, even when a hostile record changes its answer on a later read", () => {
  let reads = 0;
  const hostile = new Proxy(good(), {
    getOwnPropertyDescriptor(target, key) {
      const d = Reflect.getOwnPropertyDescriptor(target, key);
      if (key === "candidateSha") {
        reads += 1;
        return { ...d, value: reads === 1 ? CAND : OTHER };
      }
      return d;
    },
    getPrototypeOf: () => Object.prototype,
  });
  const r = decide(hostile);
  assert.equal(r.candidateSha === CAND || r.candidateSha === undefined, true);
  assert.equal(r.candidateSha === OTHER, false);
});

test("an id beyond the safe-integer range is not accepted as a number", () => {
  for (const big of ["9007199254740993", "9999999999999999"]) {
    const r = decide(withChange((x) => (x.report.provenance.runId = big)));
    assert.deepEqual([r.status, passes(r)], [STATUS.NOT_VERIFIED, false]);
  }
  const obs = decide(withChange((x) => (x.observerRunId = "9007199254740993")));
  assert.deepEqual([obs.status, passes(obs)], [STATUS.NOT_VERIFIED, false]);
});

test("a getter on any record is never invoked and the input is not a pass", () => {
  let called = 0;
  const x = good();
  Object.defineProperty(x.run, "headSha", {
    get() {
      called += 1;
      return CAND;
    },
    enumerable: true,
  });
  assert.equal(passes(decide(x)), false);
  const y = good();
  Object.defineProperty(y.jobs[0], "conclusion", {
    get() {
      called += 1;
      return "success";
    },
    enumerable: true,
  });
  assert.equal(passes(decide(y)), false);
  assert.equal(called, 0);
});

test("a prototype-forged or subclassed record is not read as plain data", () => {
  class Run {
    constructor(r) {
      Object.assign(this, r);
    }
  }
  assert.equal(passes(decide(withChange((x) => (x.run = new Run(x.run))))), false);
  const jobs = withChange((x) => (x.jobs = Object.assign(Object.create(Array.prototype), x.jobs)));
  assert.equal(passes(decide(jobs)), false);
});

test("passes() accepts only a result this module issued", () => {
  const forged = { status: STATUS.PASS, reasons: [], assurance: ASSURANCE };
  assert.equal(passes(forged), false);
  assert.equal(passes(null), false);
  assert.equal(passes(undefined), false);
  assert.equal(passes(decide(good())), true);
});

test("a result is frozen and does not echo raw hostile text", () => {
  const r = decide(withChange((x) => (x.run.event = "x".repeat(5000))));
  assert.equal(Object.isFrozen(r) && Object.isFrozen(r.reasons), true);
  assert.ok(r.reasons.join(" ").length < 600);
});

test("the input is not modified", () => {
  const x = good();
  const before = JSON.stringify(x);
  decide(x);
  assert.equal(JSON.stringify(x), before);
});

test("a decision is deterministic", () => {
  assert.deepEqual(decide(good()), decide(good()));
  const bad = withChange((x) => x.jobs.splice(1, 1));
  assert.deepEqual(decide(bad), decide(bad));
});

test("the module is pure: it imports nothing and names no I/O, network or process API", () => {
  const text = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "postMergeAggregate.mjs"), "utf8");
  const src = text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.doesNotMatch(
    src,
    /\b(?:require|fetch|child_process|XMLHttpRequest|WebSocket|eval)\b|node:|\bprocess\.|\bFunction\(/,
  );
});
