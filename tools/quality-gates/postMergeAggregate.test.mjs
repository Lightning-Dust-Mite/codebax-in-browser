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
  aggregateJob: "post-merge-aggregate",
  branch: "main",
  repository: "Lightning-Dust-Mite/codebax-in-browser",
});
const job = (name, over = {}) => ({
  name,
  status: "completed",
  conclusion: "success",
  headSha: CAND,
  runId: 42,
  ...over,
});
const report = (over = {}) => ({
  schema: 1,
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
  expected: expected(),
  run: {
    id: 42,
    name: "chrome-e2e",
    path: ".github/workflows/chrome-e2e.yml",
    event: "push",
    headSha: CAND,
    status: "completed",
    headBranch: "main",
    repository: "Lightning-Dust-Mite/codebax-in-browser",
    headRepository: "Lightning-Dust-Mite/codebax-in-browser",
  },
  jobs: [
    job("real-chrome"),
    job("report-receipt"),
    job("post-merge-aggregate", { status: "in_progress", conclusion: null }),
  ],
  report: report(),
  reportHeadSha: CAND,
  reportRunId: 42,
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

test("an unexpected skip names itself, and only a job the expectation allows may be skipped", () => {
  const skipped = withChange((x) => (x.jobs[1] = job("report-receipt", { conclusion: "skipped" })));
  assert.match(decide(skipped).reasons.join(" "), /unexpected skip/);
  skipped.expected.allowedSkippedJobs = ["report-receipt"];
  assert.equal(decide(skipped).status, STATUS.PASS);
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

test("a failed or cancelled job that is not required also fails; a skipped extra one and the aggregate itself do not", () => {
  for (const conclusion of ["failure", "cancelled"]) {
    const r = decide(withChange((x) => x.jobs.push(job("lint", { conclusion }))));
    assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
  }
  assert.equal(decide(withChange((x) => x.jobs.push(job("optional", { conclusion: "skipped" })))).status, STATUS.PASS);
  assert.equal(
    decide(withChange((x) => (x.jobs[2] = job("post-merge-aggregate", { conclusion: "failure" })))).status,
    STATUS.PASS,
  );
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
  assert.equal(decide(withChange((x) => (x.run.event = "schedule"))).status, STATUS.PASS);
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

test("a same-SHA receipt from a different run cannot pass, and a receipt with no run id is not a pass", () => {
  const r = decide(withChange((x) => (x.reportRunId = 41)));
  assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
  assert.match(r.reasons.join(" "), /different workflow run/);
  for (const id of [undefined, null, 0, -1, 42.5, "42"]) {
    const n = decide(withChange((x) => (x.reportRunId = id)));
    assert.deepEqual([n.status, passes(n)], [STATUS.NOT_VERIFIED, false]);
  }
});

test("a receipt for another commit, or with no head named, cannot pass even when it says PASS", () => {
  const r = decide(withChange((x) => (x.reportHeadSha = OTHER)));
  assert.deepEqual([r.status, passes(r)], [STATUS.FAIL, false]);
  assert.match(r.reasons.join(" "), /different commit/);
  for (const sha of [undefined, null, "", "short"])
    assert.equal(passes(decide(withChange((x) => (x.reportHeadSha = sha)))), false);
});

// ---- the expectation, hostile input, and the decision's own integrity ----------------------------------------------------------
test("a malformed expectation is never a pass", () => {
  const changes = [
    (e) => (e.workflow = ""),
    (e) => (e.workflowPath = 5),
    (e) => (e.events = []),
    (e) => (e.requiredJobs = []),
    (e) => (e.requiredJobs = ["real-chrome", "real-chrome"]),
    (e) => (e.requiredJobs = ["real-chrome", "post-merge-aggregate"]),
    (e) => (e.aggregateJob = undefined),
    (e) => (e.branch = ""),
    (e) => (e.repository = undefined),
    (e) => (e.allowedSkippedJobs = "report-receipt"),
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
