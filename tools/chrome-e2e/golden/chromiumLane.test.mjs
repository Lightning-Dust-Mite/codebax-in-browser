// CIB-109 Chromium-family lane: no browser is started; the resolver, probe and shared runner are injected.
import assert from "node:assert/strict";
import test from "node:test";
import { plansFor } from "./browsers.mjs";
import {
  binaryPathHash,
  CHROMIUM_KINDS,
  laneOverall,
  mergeRunnerReport,
  parseLaneArgs,
  probeVersion,
  resolveBinary,
  runLane,
  unrunResults,
} from "./chromiumLane.mjs";
import { SCENARIOS } from "./scenarios.mjs";

const IDS = SCENARIOS.map((s) => s.id);
const args = (over = {}) => ({ ...parseLaneArgs([]), ...over });
const freshReport = (status = "PASS") => ({
  status,
  evidenceSource: "fresh-run",
  counts: {},
  scenarios: [
    ...plansFor("chromium")
      .filter(({ plan }) => plan.runnable)
      .map(({ scenario }) => ({ id: scenario.id, status, mandatory: true, reasons: [] })),
    { id: "GJ-GATE-G1-HARNESS", status, mandatory: true, reasons: [] },
  ],
});

test("an absent binary is NOT_RUN for every scenario and never PASS", () => {
  const r = runLane(args({ browser: "edge" }), { resolve: () => ({ path: null, source: "absent" }) });
  assert.equal(r.verdict.status, "NOT_RUN");
  assert.equal(r.verdict.exitCode, 3);
  assert.deepEqual(
    r.scenarios.map((s) => s.id),
    IDS,
  );
  assert.ok(r.scenarios.every((s) => s.status === "NOT_RUN"));
  assert.equal(r.browser.binaryPathSha256, null);
  assert.match(r.scenarios[0].reasons[0], /EDGE_BIN/);
});

test("a binary that will not report a version is BLOCKED, not PASS", () => {
  const r = runLane(args(), { resolve: () => ({ path: "/x/chrome", source: "explicit" }), probe: () => null });
  assert.equal(r.verdict.status, "BLOCKED");
  assert.ok(r.scenarios.every((s) => s.status === "BLOCKED"));
});

test("a missing runner report is BLOCKED", () => {
  const r = runLane(args(), {
    resolve: () => ({ path: "/x/chrome", source: "env" }),
    probe: () => "139.0.1.2",
    run: () => ({ code: 1, report: null }),
  });
  assert.equal(r.verdict.status, "BLOCKED");
});

test("version, name and a path hash (not the path) are recorded", () => {
  const r = runLane(args({ browser: "brave" }), {
    resolve: () => ({ path: "/opt/fake-browser/secret-dir/brave", source: "explicit" }),
    probe: () => "140.1.80.2",
    run: () => ({ code: 0, report: freshReport() }),
  });
  assert.equal(r.browser.version, "140.1.80.2");
  assert.equal(r.browser.name, "Brave");
  assert.equal(r.browser.binaryPathSha256, binaryPathHash("/opt/fake-browser/secret-dir/brave"));
  assert.match(r.browser.binaryPathSha256, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(r).includes("secret-dir"), "the binary path must not appear in the report");
  assert.equal(r.verdict.status, "PASS");
});

test("probeVersion parses the version and returns null on failure", () => {
  assert.equal(
    probeVersion("b", () => ({ status: 0, stdout: "Google Chrome for Testing 139.0.7258.66 \n" })),
    "139.0.7258.66",
  );
  assert.equal(
    probeVersion("b", () => ({ status: 1, stdout: "" })),
    null,
  );
  assert.equal(
    probeVersion("b", () => ({ error: new Error("ENOENT") })),
    null,
  );
  assert.equal(
    probeVersion("b", () => ({ status: 0, stdout: "hello" })),
    null,
  );
});

test("scenario ids are identical across lanes and equal the shared registry", () => {
  const absent = runLane(args({ browser: "arc" }), { resolve: () => ({ path: null, source: "absent" }) });
  const ran = runLane(args(), {
    resolve: () => ({ path: "/x/c", source: "env" }),
    probe: () => "1.2.3",
    run: () => ({ code: 0, report: freshReport() }),
  });
  assert.deepEqual(
    absent.scenarios.map((s) => s.id),
    IDS,
  );
  assert.deepEqual(
    ran.scenarios.map((s) => s.id),
    IDS,
  );
  assert.deepEqual(
    unrunResults("NOT_RUN", "x").map((s) => s.id),
    IDS,
  );
});

test("aggregation never upgrades NOT_RUN to PASS", () => {
  // a runner report that is missing a registry scenario leaves it NOT_RUN and the lane NOT_RUN
  const partial = freshReport();
  partial.scenarios = partial.scenarios.slice(1);
  const merged = mergeRunnerReport(partial);
  assert.ok(merged.scenarios.some((s) => s.status === "NOT_RUN"));
  assert.equal(laneOverall([...merged.gate, ...merged.scenarios], { fresh: true }).status, "NOT_RUN");
  // a replayed report is not fresh evidence
  assert.equal(laneOverall([{ status: "PASS", mandatory: true }], { fresh: false }).status, "NOT_RUN");
  // nothing judged is never PASS
  assert.equal(laneOverall([], { fresh: true }).status, "NOT_RUN");
  assert.equal(
    laneOverall(
      [
        { status: "NOT_RUN", mandatory: true },
        { status: "PASS", mandatory: true },
      ],
      { fresh: true },
    ).status,
    "NOT_RUN",
  );
  assert.equal(
    laneOverall(
      [
        { status: "PASS", mandatory: true },
        { status: "FAIL", mandatory: true },
      ],
      { fresh: true },
    ).status,
    "FAIL",
  );
  assert.equal(
    laneOverall(
      [
        { status: "PASS", mandatory: true },
        { status: "BLOCKED", mandatory: false },
      ],
      { fresh: true },
    ).status,
    "BLOCKED",
  );
  const replayed = runLane(args(), {
    resolve: () => ({ path: "/x/c", source: "env" }),
    probe: () => "1.2.3",
    run: () => ({ code: 0, report: { ...freshReport(), evidenceSource: "replayed" } }),
  });
  assert.notEqual(replayed.verdict.status, "PASS");
});

test("a lane without a run cannot be given a PASS status", () => {
  assert.throws(() => unrunResults("PASS", "x"));
});

test("a FAIL from the shared runner (negative control or real) is kept, never softened", () => {
  const rep = freshReport();
  rep.scenarios[0].status = "FAIL";
  const r = runLane(args(), {
    resolve: () => ({ path: "/x/c", source: "env" }),
    probe: () => "1.2.3",
    run: () => ({ code: 1, report: rep }),
  });
  assert.equal(r.verdict.status, "FAIL");
  assert.equal(r.scenarios[0].status, "FAIL");
});

test("the registry's declared gaps stay NOT_RUN in every lane", () => {
  const r = runLane(args(), {
    resolve: () => ({ path: "/x/c", source: "env" }),
    probe: () => "1.2.3",
    run: () => ({ code: 0, report: freshReport() }),
  });
  for (const { scenario, plan } of plansFor("chromium"))
    if (!plan.runnable) assert.equal(r.scenarios.find((s) => s.id === scenario.id).status, "NOT_RUN", scenario.id);
});

test("forbidden ports are refused", () => {
  for (const p of [9333, 9339, 9340, 3333, 9350])
    assert.throws(() => parseLaneArgs(["--port", String(p)]), /not allowed/, String(p));
  assert.equal(parseLaneArgs(["--port", "9821"]).port, 9821);
  assert.throws(() => parseLaneArgs(["--port", "80"]), /not allowed/);
});

test("binary resolution: explicit path, env var, default location, otherwise absent; unknown browser throws", () => {
  const has = (set) => (p) => set.includes(p);
  assert.deepEqual(resolveBinary("edge", { binary: "/a", exists: has(["/a"]) }), { path: "/a", source: "explicit" });
  assert.deepEqual(resolveBinary("edge", { binary: "/a", exists: has([]) }), { path: null, source: "absent" });
  assert.deepEqual(resolveBinary("brave", { env: { BRAVE_BIN: "/b" }, exists: has(["/b"]) }), {
    path: "/b",
    source: "env",
  });
  assert.deepEqual(resolveBinary("brave", { env: { BRAVE_BIN: "/gone" }, exists: has([]) }), {
    path: null,
    source: "absent",
  });
  const def = CHROMIUM_KINDS.arc.defaults()[0];
  assert.deepEqual(resolveBinary("arc", { env: {}, exists: has([def]) }), { path: def, source: "default" });
  assert.deepEqual(resolveBinary("arc", { env: {}, exists: () => false }), { path: null, source: "absent" });
  assert.throws(() => resolveBinary("safari"));
  assert.throws(() => parseLaneArgs(["--browser", "safari"]));
});
