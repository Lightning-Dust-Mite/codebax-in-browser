// node --test tools/chrome-e2e/productPath.test.mjs: the pure core of the single-session product-path runner, with a fake driver, sampler
// and clock. No browser. The real driver is productPathRun.mjs (smoke-tested separately, see the PR).
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import {
  answerFixtureRequest,
  blobHref,
  buildChromeArgs,
  egressVerdict,
  estimateMinutes,
  isBudgetRefusal,
  LifecycleTracker,
  modeProvenance,
  navIdentity,
  OFFSCREEN_RE,
  PARAMS,
  parsePidRows,
  parseRunArgs,
  runSession,
  sessionIdentities,
  softStorage,
  treeHash,
  treeOf,
  windowAdvice,
} from "./productPathLib.mjs";

const SHA_RE = /^[0-9a-f]{40}$/;

test("navIdentity: deterministic, unique commits and unique file content", () => {
  const ids = sessionIdentities(100);
  assert.deepEqual(navIdentity(7), navIdentity(7));
  assert.equal(new Set(ids.map((i) => i.sha)).size, 100);
  assert.equal(new Set(ids.map((i) => i.files["src/util.ts"])).size, 100);
  for (const i of ids) assert.match(i.sha, SHA_RE);
  assert.equal(blobHref(ids[0]), `https://github.com/${ids[0].owner}/${ids[0].repo}/blob/${ids[0].sha}/src/main.ts`);
});

test("answerFixtureRequest: page, api, tarball, favicon and everything else", () => {
  const ids = sessionIdentities(3);
  const [a] = ids;
  const page = answerFixtureRequest(
    { method: "GET", host: "github.com:44311", url: `/${a.owner}/${a.repo}/blob/${a.sha}/src/main.ts` },
    ids,
  );
  assert.equal(page.kind, "page");
  assert.equal(page.status, 200);
  assert.match(page.body.toString(), new RegExp(a.sha));
  const unknownSha = "f".repeat(40);
  assert.equal(
    answerFixtureRequest(
      { method: "GET", host: "github.com", url: `/${a.owner}/${a.repo}/blob/${unknownSha}/src/main.ts` },
      ids,
    ).kind,
    "unknown",
  );
  assert.equal(
    answerFixtureRequest(
      { method: "GET", host: "github.com", url: `/${a.owner}/${a.repo}/blob/${a.sha}/src/other.ts` },
      ids,
    ).kind,
    "unknown",
  );

  const commit = answerFixtureRequest(
    { method: "GET", host: "api.github.com", url: `/repositories/${a.repoId}/git/commits/${a.sha}` },
    ids,
  );
  assert.equal(commit.kind, "api");
  assert.equal(JSON.parse(commit.body).sha, a.sha);
  assert.equal(
    answerFixtureRequest(
      { method: "GET", host: "api.github.com", url: `/repositories/${a.repoId}/git/commits/${unknownSha}` },
      ids,
    ).status,
    404,
  );
  assert.equal(
    answerFixtureRequest({ method: "POST", host: "api.github.com", url: `/repos/${a.owner}/${a.repo}` }, ids).kind,
    "unknown",
  );

  const tar = answerFixtureRequest(
    { method: "GET", host: "codeload.github.com", url: `/${a.owner}/${a.repo}/tar.gz/${a.sha}` },
    ids,
  );
  assert.equal(tar.kind, "tarball");
  const raw = gunzipSync(tar.body).toString("latin1");
  assert.ok(raw.includes(`${a.repo}-${a.sha}/src/util.ts`));
  assert.ok(raw.includes("// navigation 1"));
  assert.equal(
    answerFixtureRequest(
      { method: "GET", host: "codeload.github.com", url: `/${a.owner}/${a.repo}/tar.gz/${unknownSha}` },
      ids,
    ).kind,
    "unknown",
  );

  assert.equal(answerFixtureRequest({ method: "GET", host: "github.com", url: "/favicon.ico" }, ids).kind, "favicon");
  assert.equal(answerFixtureRequest({ method: "GET", host: "evil.example", url: "/" }, ids).kind, "unknown");
});

test("OFFSCREEN_RE matches only an extension's offscreen.html", () => {
  const id = "a".repeat(32);
  assert.ok(OFFSCREEN_RE.test(`chrome-extension://${id}/offscreen.html`));
  assert.ok(OFFSCREEN_RE.test(`chrome-extension://${id}/offscreen.html?x=1`));
  assert.ok(!OFFSCREEN_RE.test(`chrome-extension://${id}/options.html`));
  assert.ok(!OFFSCREEN_RE.test("https://github.com/offscreen.html"));
});

const off = (id, url = `chrome-extension://${"b".repeat(32)}/offscreen.html`) => ({ targetId: id, url, type: "other" });

test("LifecycleTracker: attributes a document to the navigation current at creation, even if destroyed later", () => {
  const t = new LifecycleTracker();
  t.beginNav(1);
  t.onTargetInfo(off("d1"), 1000);
  t.markTerminal(1, 1500);
  t.beginNav(2);
  t.onTargetDestroyed("d1", 9000); // arrives during navigation 2
  const o1 = t.offscreenOf(1);
  assert.deepEqual(o1, { createdMs: 1000, destroyedMs: 9000, releaseMs: 7500, lifetimeMs: 8000, released: true });
  assert.equal(t.offscreenOf(2).createdMs, null);
});

test("LifecycleTracker: a navigation without a document is not observed, and an undestroyed one is not released", () => {
  const t = new LifecycleTracker();
  t.beginNav(1);
  assert.deepEqual(t.offscreenOf(1), {
    createdMs: null,
    destroyedMs: null,
    releaseMs: null,
    lifetimeMs: null,
    released: false,
  });
  t.onTargetInfo(off("d1"), 10);
  t.markTerminal(1, 20);
  const o = t.offscreenOf(1);
  assert.equal(o.createdMs, 10);
  assert.equal(o.released, false);
  assert.equal(o.releaseMs, null);
  assert.equal(t.alive, 1);
});

test("LifecycleTracker: release is not clamped and not invented when the terminal status was never seen", () => {
  const t = new LifecycleTracker();
  t.beginNav(1);
  t.onTargetInfo(off("d1"), 100);
  t.onTargetDestroyed("d1", 400);
  t.markTerminal(1, 500); // the status was polled late: destroyed BEFORE it was observed
  assert.equal(t.offscreenOf(1).releaseMs, -100);
  const u = new LifecycleTracker();
  u.beginNav(1);
  u.onTargetInfo(off("d1"), 100);
  u.onTargetDestroyed("d1", 400);
  assert.equal(u.offscreenOf(1).releaseMs, null); // no terminal status observed
  assert.equal(u.offscreenOf(1).released, false);
});

test("LifecycleTracker: repeated target info for one document is one document; other targets are ignored; overlaps are recorded", () => {
  const t = new LifecycleTracker();
  t.beginNav(1);
  t.onTargetInfo(off("d1", "about:blank"), 1);
  assert.equal(t.documentCount, 0);
  t.onTargetInfo(off("d1"), 2);
  t.onTargetInfo(off("d1"), 3);
  assert.equal(t.documentCount, 1);
  t.beginNav(2);
  t.onTargetInfo(off("d2"), 4);
  assert.equal(t.overlaps.length, 1);
  t.onTargetDestroyed("unknown", 5);
  assert.equal(t.alive, 2);
});

// ---- runSession with fakes ----------------------------------------------------------------------------------------------------------
function harness(over = {}) {
  let t = 5000; // the session origin is not zero, as in the real runner
  const clock = {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
  const tracker = new LifecycleTracker();
  const calls = [];
  const sampled = [];
  const state = {
    apiCalls: 4,
    replies: [],
    terminal: { phase: "complete" },
    worker: "stopped",
    alive: true,
    releaseDelay: 400,
    createOffscreen: true,
    ...over,
  };
  const driver = {
    alive: () => state.alive,
    workerState: () => state.worker,
    recycleWorker: async () => void calls.push("recycle"),
    navigate: async (id) => {
      calls.push(`navigate ${id.nav}`);
      t += 300;
    },
    requestIndex: async (id) => {
      calls.push(`index ${id.nav}`);
      const r = state.replies.shift() ?? { status: "started", jobId: `job${id.nav}` };
      if (r.status === "started" && state.createOffscreen) tracker.onTargetInfo(off(`doc${id.nav}`), t);
      t += 200;
      return r;
    },
    pollTerminal: async (jobId) => {
      calls.push(`poll ${jobId}`);
      t += 1000;
      if (state.createOffscreen) {
        const nav = Number(jobId.replace("job", ""));
        // the document goes away `releaseDelay` ms after the terminal status is observed
        state.pendingDestroy = { id: `doc${nav}`, at: t + state.releaseDelay };
      }
      return state.terminal;
    },
    takeApiCalls: () => state.apiCalls,
  };
  const sample = async (name, cycle) => {
    if (state.pendingDestroy && t >= state.pendingDestroy.at) {
      tracker.onTargetDestroyed(state.pendingDestroy.id, state.pendingDestroy.at);
      state.pendingDestroy = null;
    }
    sampled.push({ name, cycle, at: t });
    return {
      name,
      cycle,
      tStartMs: 0,
      durMs: 1,
      mb: 10,
      okCount: 1,
      exitedCount: 0,
      failedCount: 0,
      procs: [{ pid: 1, kind: "browser", status: "ok", mb: 10 }],
    };
  };
  return { clock, tracker, driver, sample, calls, sampled, state, now: () => t };
}

test("runSession: samples the baseline then each V2 offset, relative to the terminal status, in order", async () => {
  const h = harness();
  const plan = { ...PARAMS, navigations: 2 };
  const r = await runSession({
    plan,
    identities: sessionIdentities(2),
    driver: h.driver,
    sample: h.sample,
    clock: h.clock,
    tracker: h.tracker,
  });
  assert.equal(r.outcome, "complete");
  assert.deepEqual(
    h.sampled.slice(0, 5).map((s) => s.name),
    ["pre", "post_+0s", "post_+10s", "post_+20s", "post_+30s"],
  );
  const terminal1 = r.navs[0].terminal.tMs + 5000; // absolute
  assert.deepEqual(
    h.sampled.slice(1, 5).map((s) => s.at - terminal1),
    [0, 10_000, 20_000, 30_000],
  );
  assert.equal(r.samples.length, 10);
  assert.deepEqual([...new Set(r.samples.map((s) => s.cycle))], [1, 2]);
  // tStartMs is the runner's own clock relative to the session origin, not the sampler subprocess's
  assert.ok(r.samples.every((s, i, a) => i === 0 || s.tStartMs >= a[i - 1].tStartMs));
  assert.equal(r.samples[0].tStartMs, 0);
});

test("runSession: records the offscreen lifecycle, API calls, worker state and reply per navigation", async () => {
  const h = harness();
  const r = await runSession({
    plan: { ...PARAMS, navigations: 1 },
    identities: sessionIdentities(1),
    driver: h.driver,
    sample: h.sample,
    clock: h.clock,
    tracker: h.tracker,
  });
  const n = r.navs[0];
  assert.equal(n.indexReply.status, "started");
  assert.equal(n.terminal.phase, "complete");
  assert.equal(n.offscreen.released, true);
  assert.equal(n.offscreen.releaseMs, 400);
  assert.ok(n.offscreen.createdMs >= 0 && n.offscreen.createdMs < n.terminal.tMs); // relative to the origin
  assert.equal(n.apiCalls, 4);
  assert.equal(n.workerBefore, "stopped");
});

test("runSession: no offscreen document seen means not observed, never released", async () => {
  const h = harness({ createOffscreen: false });
  const r = await runSession({
    plan: { ...PARAMS, navigations: 1 },
    identities: sessionIdentities(1),
    driver: h.driver,
    sample: h.sample,
    clock: h.clock,
    tracker: h.tracker,
  });
  assert.deepEqual(r.navs[0].offscreen, {
    createdMs: null,
    destroyedMs: null,
    releaseMs: null,
    lifetimeMs: null,
    released: false,
  });
});

test("runSession: a document destroyed only after its navigation was recorded is still attributed to it at the end", async () => {
  const h = harness({ releaseDelay: 50_000 }); // later than the +30 s sample
  const r = await runSession({
    plan: { ...PARAMS, navigations: 1 },
    identities: sessionIdentities(1),
    driver: h.driver,
    sample: h.sample,
    clock: h.clock,
    tracker: h.tracker,
  });
  assert.equal(r.navs[0].offscreen.released, false);
  h.tracker.onTargetDestroyed("doc1", h.now() + 10);
  const again = h.tracker.offscreenOf(1, 5000);
  assert.equal(again.released, true);
});

test("runSession: stops and recycles the worker before the estimated budget is spent, and records it", async () => {
  const h = harness({ apiCalls: 20 });
  const plan = { ...PARAMS, navigations: 4, recycleAfterCalls: 36 };
  const r = await runSession({
    plan,
    identities: sessionIdentities(4),
    driver: h.driver,
    sample: h.sample,
    clock: h.clock,
    tracker: h.tracker,
  });
  assert.equal(h.calls.filter((c) => c === "recycle").length, 1); // after navigation 2 (40 calls >= 36), before navigation 3
  assert.equal(r.perturbations.length, 1);
  assert.match(r.perturbations[0], /before navigation 3/);
  assert.ok(h.calls.indexOf("recycle") < h.calls.indexOf("navigate 3"));
});

test("runSession: a budget refusal recycles the worker and repeats the request once; other refusals are recorded, not retried", async () => {
  const h = harness();
  h.state.replies = [{ status: "refused", reason: "too-many-requests" }];
  const r = await runSession({
    plan: { ...PARAMS, navigations: 1 },
    identities: sessionIdentities(1),
    driver: h.driver,
    sample: h.sample,
    clock: h.clock,
    tracker: h.tracker,
  });
  assert.equal(h.calls.filter((c) => c.startsWith("index")).length, 2);
  assert.equal(r.navs[0].indexReply.status, "started");
  assert.match(r.perturbations[0], /too-many-requests/);

  const g = harness();
  g.state.replies = [{ status: "refused", reason: "busy" }];
  const q = await runSession({
    plan: { ...PARAMS, navigations: 1 },
    identities: sessionIdentities(1),
    driver: g.driver,
    sample: g.sample,
    clock: g.clock,
    tracker: g.tracker,
  });
  assert.equal(g.calls.filter((c) => c.startsWith("index")).length, 1);
  assert.deepEqual(q.navs[0].indexReply, { status: "refused", reason: "busy" });
  assert.equal(q.navs[0].terminal, null);
  assert.match(q.navs[0].error, /busy/);
  assert.equal(q.samples.length, 5); // the series keeps its points
  assert.ok(isBudgetRefusal("rate-limited") && !isBudgetRefusal("busy"));
});

test("runSession: a job that never reaches a terminal status is recorded as such", async () => {
  const h = harness({ terminal: null });
  const r = await runSession({
    plan: { ...PARAMS, navigations: 1 },
    identities: sessionIdentities(1),
    driver: h.driver,
    sample: h.sample,
    clock: h.clock,
    tracker: h.tracker,
  });
  assert.equal(r.navs[0].terminal, null);
  assert.match(r.navs[0].error, /no terminal status/);
  assert.equal(r.navs[0].offscreen.released, false);
});

test("runSession: browser gone ends the session as error with the data so far; shouldStop ends it as aborted", async () => {
  const h = harness();
  let n = 0;
  h.driver.alive = () => {
    n += 1;
    return n < 2; // alive for navigation 1 only
  };
  const r = await runSession({
    plan: { ...PARAMS, navigations: 3 },
    identities: sessionIdentities(3),
    driver: h.driver,
    sample: h.sample,
    clock: h.clock,
    tracker: h.tracker,
  });
  assert.equal(r.outcome, "error");
  assert.match(r.error, /browser is gone before navigation 2/);
  assert.equal(r.navs.length, 1);

  const g = harness();
  let k = 0;
  const s = await runSession({
    plan: { ...PARAMS, navigations: 3 },
    identities: sessionIdentities(3),
    driver: g.driver,
    sample: g.sample,
    clock: g.clock,
    tracker: g.tracker,
    shouldStop: () => {
      k += 1;
      return k > 1 ? "interrupted" : null;
    },
  });
  assert.equal(s.outcome, "aborted");
  assert.equal(s.navs.length, 1);
});

test("runSession: a thrown driver error is an error outcome, never a complete one", async () => {
  const h = harness();
  h.driver.navigate = async () => {
    throw new Error("cdp closed");
  };
  const r = await runSession({
    plan: { ...PARAMS, navigations: 2 },
    identities: sessionIdentities(2),
    driver: h.driver,
    sample: h.sample,
    clock: h.clock,
    tracker: h.tracker,
  });
  assert.equal(r.outcome, "error");
  assert.equal(r.error, "cdp closed");
});

test("runSession: persists a partial file after every navigation, marked aborted until the end", async () => {
  const h = harness();
  const seen = [];
  await runSession({
    plan: { ...PARAMS, navigations: 3 },
    identities: sessionIdentities(3),
    driver: h.driver,
    sample: h.sample,
    clock: h.clock,
    tracker: h.tracker,
    persist: (m) => seen.push([m.outcome, m.navs.length]),
  });
  assert.deepEqual(seen, [
    ["aborted", 1],
    ["aborted", 2],
    ["aborted", 3],
  ]);
});

test("estimateMinutes and windowAdvice: 100 navigations do not fit the 30 minute window, and the advice says so", () => {
  const est = estimateMinutes(PARAMS);
  assert.ok(est > 55 && est < 65, `estimate ${est}`);
  const w = windowAdvice(est);
  assert.equal(w.fitsDefaultWindow, false);
  assert.ok(w.proposedWindowMin > est && w.proposedGraceMin >= 10);
  assert.match(w.note, /chunking is not equivalent/);
  const small = windowAdvice(estimateMinutes({ ...PARAMS, navigations: 5 }));
  assert.equal(small.fitsDefaultWindow, true);
});

test("treeHash is order independent and content sensitive; parsePidRows and treeOf select only our own tree", () => {
  const a = [
    { path: "a", sha256: "1" },
    { path: "b", sha256: "2" },
  ];
  assert.equal(treeHash(a).treeSha256, treeHash([...a].reverse()).treeSha256);
  assert.notEqual(
    treeHash(a).treeSha256,
    treeHash([
      { path: "a", sha256: "1" },
      { path: "b", sha256: "3" },
    ]).treeSha256,
  );
  const rows = parsePidRows("  10   1\n  11  10\n  12  11\n  20   1\n  21  20\nnot a row\n");
  assert.deepEqual(treeOf(10, rows), [10, 11, 12]);
  assert.deepEqual(treeOf(99, rows), [99]);
});

test("buildChromeArgs pins the egress controls: no proxy, resolver map with NOTFOUND for everything else", () => {
  const a = buildChromeArgs({ headed: false, profile: "/p", extDir: "/e", serverPort: 4443 });
  assert.ok(a.includes("--no-proxy-server"));
  const rules = a
    .find((x) => x.startsWith("--host-resolver-rules="))
    .split("=")
    .slice(1)
    .join("=");
  assert.ok(rules.includes("MAP github.com 127.0.0.1:4443"));
  assert.ok(rules.includes("MAP * ~NOTFOUND") && rules.includes("EXCLUDE 127.0.0.1"));
  assert.ok(rules.indexOf("MAP github.com") < rules.indexOf("MAP * ~NOTFOUND"));
  assert.ok(
    a.includes("--headless=new") &&
      !buildChromeArgs({ headed: true, profile: "/p", extDir: "/e", serverPort: 1 }).includes("--headless=new"),
  );
  assert.ok(a.includes("--load-extension=/e") && a.includes("--remote-debugging-port=0"));
});

test("egressVerdict reports unknown requests at the fixture", () => {
  assert.equal(egressVerdict({ unknown: [] }).allFixtureRequestsKnown, true);
  assert.equal(egressVerdict({ unknown: [{}] }).allFixtureRequestsKnown, false);
});

test("buildChromeArgs control: extDir null drops only --load-extension", () => {
  const withExt = buildChromeArgs({ headed: false, profile: "/p", extDir: "/e", serverPort: 4443 });
  const control = buildChromeArgs({ headed: false, profile: "/p", extDir: null, serverPort: 4443 });
  assert.ok(!control.some((a) => a.startsWith("--load-extension")));
  assert.deepEqual(
    withExt.filter((a) => !a.startsWith("--load-extension")),
    control,
  );
  assert.ok(control.includes("--no-proxy-server") && control.includes("--ignore-certificate-errors"));
});

test("parseRunArgs: defaults, control flag, validation", () => {
  const d = parseRunArgs(["--out", "/o.json"]);
  assert.deepEqual(
    { control: d.control, headed: d.headed, plan: d.plan, navigations: d.navigations, out: d.out },
    { control: false, headed: false, plan: false, navigations: PARAMS.navigations, out: "/o.json" },
  );
  assert.equal(d.maxMinutes, Math.ceil(estimateMinutes(PARAMS) * 1.5 + 5));
  const c = parseRunArgs([
    "--no-extension",
    "--navigations",
    "100",
    "--max-minutes",
    "85",
    "--out",
    "/c.json",
    "--headed",
  ]);
  assert.deepEqual(
    { control: c.control, navigations: c.navigations, maxMinutes: c.maxMinutes, headed: c.headed },
    { control: true, navigations: 100, maxMinutes: 85, headed: true },
  );
  assert.equal(parseRunArgs(["--plan", "--no-extension"]).out, null);
  assert.throws(() => parseRunArgs([]), /missing --out/);
  assert.throws(() => parseRunArgs(["--out", "/o", "--navigations", "0"]), /positive integer/);
  assert.throws(() => parseRunArgs(["--out", "/o", "--navigations", "x"]), /positive integer/);
  assert.throws(() => parseRunArgs(["--out", "/o", "--max-minutes", "-1"]), /positive number/);
});

test("runSession control: same schedule and samples, no index request and no polling", async () => {
  const plan = { ...PARAMS, navigations: 2, offsetsS: [0, 10] };
  let t = 0;
  const clock = {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
  const calls = [];
  const driver = {
    alive: () => true,
    workerState: () => "unknown",
    recycleWorker: async () => calls.push("recycle"),
    navigate: async (id) => calls.push(`nav${id.nav}`),
    requestIndex: async () => calls.push("requestIndex"),
    pollTerminal: async () => calls.push("pollTerminal"),
    takeApiCalls: () => 0,
  };
  const names = [];
  const r = await runSession({
    plan,
    identities: sessionIdentities(2),
    driver,
    sample: async (name, cycle) => {
      names.push(`${name}:${cycle}`);
      return { name, cycle, mb: 1, okCount: 0, procs: [] };
    },
    clock,
    tracker: new LifecycleTracker(),
    control: true,
  });
  assert.equal(r.outcome, "complete");
  assert.deepEqual(calls, ["nav1", "nav2"]);
  assert.deepEqual(names, ["pre:1", "post_+0s:1", "post_+10s:1", "pre:2", "post_+0s:2", "post_+10s:2"]);
  assert.equal(r.navs[0].indexReply.status, "skipped");
  assert.equal(r.navs[0].error, undefined);
});

test("parseRunArgs: --extension-idle is its own mode and excludes --no-extension", () => {
  const i = parseRunArgs(["--extension-idle", "--out", "/i.json"]);
  assert.deepEqual({ control: i.control, extensionIdle: i.extensionIdle }, { control: false, extensionIdle: true });
  const d = parseRunArgs(["--out", "/o.json"]);
  assert.equal(d.extensionIdle, false);
  assert.equal(parseRunArgs(["--no-extension", "--out", "/c.json"]).extensionIdle, false);
  assert.throws(() => parseRunArgs(["--extension-idle", "--no-extension", "--out", "/o"]), /mutually exclusive/);
});

test("buildChromeArgs idle arm: --load-extension is present, identical to the normal mode", () => {
  const args = buildChromeArgs({ headed: false, profile: "/p", extDir: "/e", serverPort: 4443 });
  assert.ok(args.includes("--load-extension=/e"));
});

function fakeSession(extra = {}) {
  let t = 0;
  const calls = [];
  const driver = {
    alive: () => true,
    workerState: () => "unknown",
    recycleWorker: async () => calls.push("recycle"),
    navigate: async (id) => calls.push(`nav${id.nav}`),
    requestIndex: async () => {
      calls.push("requestIndex");
      return { status: "started", jobId: "j" };
    },
    pollTerminal: async () => {
      calls.push("pollTerminal");
      return { phase: "complete" };
    },
    takeApiCalls: () => 0,
    ...extra,
  };
  const run = (opts = {}) =>
    runSession({
      plan: { ...PARAMS, navigations: 2, offsetsS: [0, 10] },
      identities: sessionIdentities(2),
      driver,
      sample: async (name, cycle) => ({ name, cycle, mb: 1, okCount: 0, procs: [] }),
      clock: {
        now: () => t,
        sleep: async (ms) => {
          t += ms;
        },
      },
      tracker: new LifecycleTracker(),
      ...opts,
    });
  return { calls, run };
}

test("runSession extensionIdle: no requestIndex and no pollTerminal, reply skipped, no error", async () => {
  const { calls, run } = fakeSession();
  const r = await run({ extensionIdle: true });
  assert.equal(r.outcome, "complete");
  assert.deepEqual(calls, ["nav1", "nav2"]);
  assert.equal(r.navs[0].indexReply.status, "skipped");
  assert.match(r.navs[0].indexReply.reason, /extension-idle/);
  assert.equal(r.navs[0].error, undefined);
  assert.equal(r.navs[0].terminal, null);
});

test("runSession normal mode still indexes (mutation check for the idle test)", async () => {
  const { calls, run } = fakeSession();
  await run();
  assert.ok(calls.includes("requestIndex") && calls.includes("pollTerminal"));
});

test("runSession records storage on the first post sample and the nav record, in every mode when sampleStorage is on", async () => {
  const { run } = fakeSession({
    sampleStorage: async () => ({ source: "page-origin", usageBytes: 1048576, quotaBytes: 5e9, extra: "dropped" }),
  });
  for (const opts of [{}, { control: true }, { extensionIdle: true }]) {
    const r = await run({ ...opts, sampleStorage: true });
    const want = { source: "page-origin", usageBytes: 1048576, quotaBytes: 5e9 };
    assert.deepEqual(r.navs[0].storage, want);
    assert.deepEqual(r.samples.find((s) => s.name === "post_+0s" && s.cycle === 1).storage, want);
    assert.equal(r.samples.find((s) => s.name === "post_+10s").storage, undefined);
    assert.equal(r.samples.find((s) => s.name === "pre").storage, undefined);
  }
});

test("storage sampling fails soft: a throwing or malformed sampler gives null and the run completes", async () => {
  for (const sampleStorage of [
    async () => {
      throw new Error("boom");
    },
    async () => null,
    async () => ({ source: "x", usageBytes: "12", quotaBytes: 1 }),
  ]) {
    const r = await fakeSession({ sampleStorage }).run({ sampleStorage: true });
    assert.equal(r.outcome, "complete");
    assert.equal(r.navs.length, 2);
    assert.equal(r.navs[0].storage, null);
    assert.equal(r.samples.find((s) => s.name === "post_+0s").storage, null);
  }
  assert.equal(await softStorage({}), undefined);
});

test("storage sampling is OFF by default: the sampler is never called and no storage field appears", async () => {
  let called = 0;
  const { run } = fakeSession({
    sampleStorage: async () => {
      called += 1;
      return { source: "page-origin", usageBytes: 1, quotaBytes: 2 };
    },
  });
  for (const opts of [{}, { control: true }, { extensionIdle: true }]) {
    const r = await run(opts);
    assert.ok(r.navs.every((n) => !("storage" in n)));
    assert.ok(r.samples.every((s) => !("storage" in s)));
  }
  assert.equal(called, 0);
});

test("parseRunArgs: --sample-storage is opt-in and independent of the mode", () => {
  assert.equal(parseRunArgs(["--out", "/o"]).sampleStorage, false);
  for (const m of [[], ["--no-extension"], ["--extension-idle"]])
    assert.equal(parseRunArgs([...m, "--sample-storage", "--out", "/o"]).sampleStorage, true);
});

test("modeProvenance records all three flags explicitly", () => {
  assert.deepEqual(modeProvenance(parseRunArgs(["--out", "/o"])), {
    control: false,
    extensionIdle: false,
    sampleStorage: false,
  });
  assert.deepEqual(modeProvenance(parseRunArgs(["--extension-idle", "--sample-storage", "--out", "/o"])), {
    control: false,
    extensionIdle: true,
    sampleStorage: true,
  });
});

test("a driver with no storage sampler leaves the schema unchanged even when sampling is requested", async () => {
  const r = await fakeSession().run({ control: true, sampleStorage: true });
  assert.ok(!("storage" in r.navs[0]));
  assert.ok(r.samples.every((s) => !("storage" in s)));
});
