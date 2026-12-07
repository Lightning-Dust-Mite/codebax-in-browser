import assert from "node:assert/strict";
import test from "node:test";
import { checkPr, compareSummary, EXIT, fetchIssue, main, missingEnv, prClaims, tokens } from "./verify-ticket-id.mjs";

const ENV = {
  JIRA_BASE_URL: "https://example.atlassian.net/",
  JIRA_EMAIL: "a@example.test",
  JIRA_API_TOKEN: "s3cret-token",
};
const ISSUES = {
  "CIB-143":
    "[MVP1] Partial-index serving: completeness flag, Tier A eligibility, tagging and gated serving (ADR-0016)",
  "CIB-99": "[Blog][article] Mobile and tablet resource constraints",
};

// Stub fetch: never touches the network; records requests so credential handling can be asserted.
function stub(calls = []) {
  return async (url, init) => {
    calls.push({ url, init });
    const key = /issue\/([A-Z0-9-]+)\?/.exec(url)?.[1];
    if (!(key in ISSUES)) return { ok: false, status: 404, json: async () => ({}) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        key,
        fields: { summary: ISSUES[key], issuetype: { name: "Task" }, status: { name: "To Do" } },
      }),
    };
  };
}
const capture = () => {
  const out = [];
  const err = [];
  return {
    out,
    err,
    deps: (extra = {}) => ({ out: (l) => out.push(l), err: (l) => err.push(l), fetch: stub(), ...extra }),
  };
};

test("tokens drop tags, stopwords, short words and plural endings", () => {
  assert.deepEqual(tokens("[MVP1] Serving the partial indexes, for ADRs and class"), [
    "serving",
    "partial",
    "index",
    "adr",
    "class",
  ]);
});

test("compareSummary measures the share of intent words found in the summary", () => {
  const r = compareSummary(ISSUES["CIB-143"], "partial index serving");
  assert.equal(r.coverage, 1);
  assert.equal(compareSummary(ISSUES["CIB-99"], "partial index serving").coverage, 0);
});

test("missingEnv names only the absent variables", () => {
  assert.deepEqual(missingEnv({ JIRA_BASE_URL: "x" }), ["JIRA_EMAIL", "JIRA_API_TOKEN"]);
  assert.deepEqual(missingEnv(ENV), []);
});

test("fetchIssue sends basic auth to the REST path and returns the fields", async () => {
  const calls = [];
  const issue = await fetchIssue("CIB-143", ENV, stub(calls));
  assert.equal(
    calls[0].url,
    "https://example.atlassian.net/rest/api/3/issue/CIB-143?fields=summary,issuetype,status,parent",
  );
  assert.equal(
    calls[0].init.headers.Authorization,
    `Basic ${Buffer.from("a@example.test:s3cret-token").toString("base64")}`,
  );
  assert.deepEqual(issue, { key: "CIB-143", summary: ISSUES["CIB-143"], type: "Task", status: "To Do", parent: "" });
});

test("fetchIssue rejects malformed keys before any request and reports a missing issue", async () => {
  const calls = [];
  await assert.rejects(fetchIssue("../etc", ENV, stub(calls)), /not a Jira key/);
  assert.equal(calls.length, 0);
  await assert.rejects(fetchIssue("CIB-9999", ENV, stub()), /does not exist/);
});

test("main: matching intent exits 0", async () => {
  const c = capture();
  assert.equal(await main(["CIB-143", "partial index serving"], ENV, c.deps()), EXIT.MATCH);
  assert.match(c.out[0], /^MATCH CIB-143/);
});

test("main: unrelated intent exits 1 and says not to assign the key", async () => {
  const c = capture();
  assert.equal(await main(["CIB-99", "partial index serving"], ENV, c.deps()), EXIT.MISMATCH);
  assert.match(c.out.join("\n"), /MISMATCH CIB-99[\s\S]*Do not assign this key/);
});

test("main: unknown key exits 1", async () => {
  const c = capture();
  assert.equal(await main(["CIB-9999", "anything at all"], ENV, c.deps()), EXIT.MISMATCH);
  assert.match(c.err[0], /does not exist/);
});

test("main: missing credentials exit 2 BLOCKED without any request and never echo secrets", async () => {
  const c = capture();
  const calls = [];
  const code = await main(
    ["CIB-143", "partial index serving"],
    { JIRA_EMAIL: "a@example.test" },
    c.deps({ fetch: stub(calls) }),
  );
  assert.equal(code, EXIT.BLOCKED);
  assert.equal(calls.length, 0);
  assert.match(c.err[0], /^BLOCKED: set JIRA_BASE_URL, JIRA_API_TOKEN/);
  assert.match(c.err[0], /getJiraIssue/);
});

test("main: network failure and refused credentials exit 2 and do not leak the token", async () => {
  for (const f of [
    async () => {
      throw new Error("ECONNRESET s3cret-token");
    },
    async () => ({ ok: false, status: 401, json: async () => ({}) }),
  ]) {
    const c = capture();
    assert.equal(await main(["CIB-143", "partial index serving"], ENV, c.deps({ fetch: f })), EXIT.BLOCKED);
    assert.equal(c.err.join("\n").includes("s3cret-token"), false);
  }
});

test("main: bad arguments exit 64", async () => {
  for (const argv of [[], ["CIB-143"], ["nope", "x"], ["--check-pr"], ["--check-pr", "abc"]]) {
    assert.equal(await main(argv, ENV, capture().deps()), EXIT.USAGE, argv.join(" "));
  }
});

test("prClaims reads title key, Jira line and branch key", () => {
  const c = prClaims({
    title: "[CIB-143] ✨ (store): Tag eligible partial indexes",
    body: "Jira: CIB-143\n\nbody",
    headRefName: "mvp1/CIB-96/feat/serving_tag",
  });
  assert.deepEqual(c, {
    titleKey: "CIB-143",
    jiraKey: "CIB-143",
    branchKey: "CIB-96",
    titleText: "Tag eligible partial indexes",
  });
});

test("checkPr passes a consistent PR and flags a wrong key, a split Jira line and a branch mismatch", async () => {
  const good = {
    title: "[CIB-143] ✨ (store): Tag eligible partial indexes",
    body: "Jira: CIB-143",
    headRefName: "mvp1/CIB-143/feat/tag",
  };
  assert.equal((await checkPr(good, ENV, stub())).exit, EXIT.MATCH);

  const wrong = {
    title: "[CIB-99] ✨ (store): Tag eligible partial indexes",
    body: "Jira: CIB-99",
    headRefName: "mvp1/CIB-99/feat/tag",
  };
  const w = await checkPr(wrong, ENV, stub());
  assert.equal(w.exit, EXIT.MISMATCH);
  assert.match(w.lines.join("\n"), /shares no words with the summary of CIB-99/);

  const split = {
    title: "[CIB-143] ✨ (store): Tag partial indexes",
    body: "Jira: CIB-99",
    headRefName: "mvp1/CIB-96/feat/tag",
  };
  const s = (await checkPr(split, ENV, stub())).lines.join("\n");
  assert.match(s, /title key CIB-143 differs from Jira line CIB-99/);
  assert.match(s, /branch key CIB-96 differs from title key CIB-143/);
});

test("main --check-pr uses the injected gh reader and fetch", async () => {
  const c = capture();
  const ghPr = async (n) => {
    assert.equal(n, "290");
    return {
      title: "[CIB-143] ✨ (store): Tag partial indexes",
      body: "Jira: CIB-143",
      headRefName: "mvp1/CIB-143/feat/x",
    };
  };
  assert.equal(await main(["--check-pr", "290"], ENV, c.deps({ ghPr })), EXIT.MATCH);
});
