import assert from "node:assert/strict";
import { test } from "node:test";
import { EXIT, judgeHydrated, runHydratedCanary, TARGETS } from "./hydratedCanary.mjs";

const SHA = "3541888878c4d303a8bc2ad61815f4e048f55a5d";
const COMMIT_URL = `https://github.com/o/r/blob/${SHA}/a.ts`;
const BRANCH_URL = "https://github.com/o/r/blob/main/src/a.ts";
const payload = (name, path, oid = SHA) =>
  JSON.stringify({ payload: { codeViewLayoutRoute: { path, refInfo: { currentOid: oid, name } } } });
const good = (name = SHA, path = "a.ts") => ({
  regions: 1,
  cursorAreas: 1,
  rows: [1, 2, 3].map((n) => ({ id: `LC${n}`, line: String(n) })),
  embedded: [payload(name, path)],
});
const failed = (v) => v.checks.filter((c) => !c.ok).map((c) => c.id);

test("a hydrated commit page and a hydrated branch page both pass", () => {
  assert.equal(judgeHydrated(good(), COMMIT_URL).ok, true);
  assert.equal(judgeHydrated(good("main", "src/a.ts"), BRANCH_URL).ok, true);
});

test("each missing or duplicated element fails the check that names it", () => {
  assert.deepEqual(failed(judgeHydrated({ ...good(), regions: 0 }, COMMIT_URL)), ["code-region-single"]);
  assert.deepEqual(failed(judgeHydrated({ ...good(), regions: 2 }, COMMIT_URL)), ["code-region-single"]);
  assert.deepEqual(failed(judgeHydrated({ ...good(), cursorAreas: 0 }, COMMIT_URL)), ["cursor-area-single"]);
  assert.deepEqual(failed(judgeHydrated({ ...good(), cursorAreas: 2 }, COMMIT_URL)), ["cursor-area-single"]);
});

test("a row without a valid LC number, or an empty page, fails rows-numbered", () => {
  const bad = {
    ...good(),
    rows: [
      { id: "LC1", line: "1" },
      { id: "row-x", line: null },
    ],
  };
  assert.deepEqual(failed(judgeHydrated(bad, COMMIT_URL)), ["rows-numbered"]);
  assert.deepEqual(failed(judgeHydrated({ ...good(), rows: [] }, COMMIT_URL)), ["rows-numbered"]);
  const disagree = { ...good(), rows: [{ id: "LC1", line: "2" }] };
  assert.deepEqual(failed(judgeHydrated(disagree, COMMIT_URL)), ["rows-numbered"]);
});

test("the commit and path read from the page must equal the URL", () => {
  const otherCommit = "c426f19597777ba0c060250ba55f166422e8832b";
  assert.deepEqual(failed(judgeHydrated(good(otherCommit, "a.ts"), COMMIT_URL)), ["hint-matches-url"]);
  assert.deepEqual(failed(judgeHydrated(good(SHA, "other.ts"), COMMIT_URL)), ["hint-matches-url"]);
  assert.deepEqual(failed(judgeHydrated({ ...good(), embedded: [] }, COMMIT_URL)), ["hint-matches-url"]);
  assert.deepEqual(failed(judgeHydrated({ ...good(), embedded: ["{", "{"] }, COMMIT_URL)), ["hint-matches-url"]);
});

test("an unreachable network, a throw and a non-200 status are NOT_VERIFIED, never a pass", async () => {
  for (const driver of [
    { snapshot: async () => ({ kind: "unreachable", why: "net::ERR_INTERNET_DISCONNECTED" }) },
    {
      snapshot: async () => {
        throw new Error("browser crashed");
      },
    },
    { snapshot: async () => ({ kind: "status", status: 429 }) },
  ]) {
    const { exitCode, report } = await runHydratedCanary({ driver });
    assert.equal(exitCode, EXIT.NOT_VERIFIED);
    assert.equal(report.outcome, "NOT_VERIFIED");
    assert.ok(report.results.every((r) => r.verdict === "NOT_VERIFIED"));
  }
});

test("a non-200 status says which status it was", async () => {
  const { report } = await runHydratedCanary({ driver: { snapshot: async () => ({ kind: "status", status: 429 }) } });
  assert.ok(report.results.every((r) => r.why === "HTTP 429"));
});

test("a drifted page is MISMATCH even when another target could not be read", async () => {
  const driver = {
    snapshot: async (url) =>
      url === TARGETS[0].url
        ? { kind: "ok", snapshot: { ...good(), cursorAreas: 0 } }
        : { kind: "unreachable", why: "x" },
  };
  const { exitCode } = await runHydratedCanary({ driver });
  assert.equal(exitCode, EXIT.MISMATCH);
});

test("the default targets are exactly one commit URL and one branch URL, and a clean run is OK", async () => {
  assert.equal(TARGETS.length, 2);
  assert.match(TARGETS[0].url, /\/blob\/[0-9a-f]{40}\//);
  assert.match(TARGETS[1].url, /\/blob\/main\//);
  const driver = {
    snapshot: async (url) => {
      const branch = url.includes("/blob/main/");
      const path = "source/core/constants.ts";
      return { kind: "ok", snapshot: good(branch ? "main" : SHA, path) };
    },
  };
  const { exitCode, report } = await runHydratedCanary({ driver });
  assert.equal(exitCode, EXIT.OK);
  assert.equal(report.outcome, "OK");
});
