// The Python phase of the hosted real-Chrome verification (CIB-29 PR I2). Driven by run.mjs when PY_VERIFY=1, against an extension build
// that carries the CI-built engine (CODEBAX_PY_ENGINE_DIR + CODEBAX_REQUIRE_PY_ENGINE=1). Nothing here enables the production routing:
// the service worker's own analysis step is called directly with language "python" (swHarness.ts), and the shipped switch
// (PYTHON_ANALYSIS_ENABLED) is read from source and recorded.
//
// What runs, in order, all in the REAL offscreen document and the REAL pyWorker.js, under the shipped CSP:
//   1-3. three sequential analyses of the fixture (pyFixture.mjs); definitions, references and the stdlib import are judged from the shards
//        read back from the real IndexedDB store and decoded independently (lib.mjs), against the literal expectations;
//   (a)  worker constructed once, by the offscreen document, from /pyWorker.js; zero CSP violations during the analyses;
//   (c)  a fetch to the local fixture server from INSIDE that worker is CSP-blocked (the E2 control, reused);
//   (d)  crossOriginIsolated / SharedArrayBuffer observed in the worker;
//   (f)  worker heap after each analysis (garbage collected first), reported with no threshold;
//   (e)  cancel: the worker is held inside the job's message handler by the debugger (so "mid-analysis" is deterministic), the production
//        client cancels, and the ack latency (250 ms budget) and the worker's termination (30 s budget) are measured; then a fresh
//        worker answers a new job; then a second cancel is tried while the engine is demonstrably busy (CDP stops answering);
//   (g)  the offscreen document stays while the lease is held (run.mjs closes it and `afterClose` checks the worker goes with it).
// Anything not measured is NOT_VERIFIED in the evidence, never PASS.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isRejectedOutcome, PROBES, parseProbeResult, probeSource } from "./egress.mjs";
import { classifyProbe, classifyUrl, decodeShard, matchingCspSignals } from "./lib.mjs";
import {
  PY_CANCEL_IDENTITY,
  PY_FILES,
  PY_IDENTITY,
  PY_RESPAWN_IDENTITY,
  PY_SOURCE_PATHS,
  pyBusyFiles,
} from "./pyFixture.mjs";
import {
  ACK_BUDGET_MS,
  ackVerdict,
  countWorkerConstructions,
  evaluateAllStringGap,
  evaluateDefinitions,
  evaluateExternal,
  evaluateReferences,
  foreignConstructions,
  growthTable,
  RELEASE_BUDGET_MS,
} from "./pyLib.mjs";

const ENGINE_FILES = ["codebaxEngine.js", "typeshed-stdlib.js"];
const NON_PYTHON = ["notes.txt"];

/** Result of the hosted run when Python verification was not requested: recorded, not asserted. */
export function pythonNotRun(report) {
  report.python = {
    status: "NOT_RUN",
    reason:
      "PY_VERIFY is not set: this run builds the extension without the CI-built engine (chrome-e2e.yml). See the pyright-overlay-build workflow, job chrome-e2e-python.",
  };
}

let flush = () => {};
/** Writes python-evidence.json from whatever the phase had gathered; run.mjs calls it when the run ends, however it ends. */
export function flushPythonEvidence() {
  flush();
}

const sha256File = (p) => createHash("sha256").update(fs.readFileSync(p)).digest("hex");

/**
 * Runs the phase. `c` is the slice of run.mjs's state it needs (see the call site). Returns `{ productionTargetIds, afterClose }`.
 * It never throws for a failed expectation (that is an assertion); a harness fault propagates and fails the run as `harness-ran-to-completion`.
 */
export async function runPythonPhase(c) {
  const { cdp, sleep, now, assertion, report, sess, sessions, violations, network, responses, fixtureHits } = c;
  const states = {}; // id -> { status, detail } for everything that is NOT a PASS/FAIL assertion
  const state = (id, status, detail) => {
    states[id] = { status, detail };
    console.log(`${status} ${id}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  };
  const evidence = {
    schema: 1,
    NOTE: "Hosted Linux runner, one Chrome version, one run. Observed behaviour, not a support claim for Python.",
    states,
  };
  report.python = { status: "RAN", evidenceFile: "python-evidence.json" };
  flush = () => {
    evidence.states = states;
    fs.writeFileSync(path.join(c.outDir, "python-evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  };
  const workerUrl = `chrome-extension://${c.extensionId}/pyWorker.js`;
  const productionTargetIds = new Set();
  const longEval = async (session, expression) => {
    const r = await cdp.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      session,
      240_000,
    );
    if (r.exceptionDetails)
      throw new Error(`evaluate failed: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ""}`);
    return r.result.value;
  };
  const sw = (expr) => longEval(c.swSession, expr);
  const contexts = () => sw("globalThis.__cbx.contexts()");

  // ---- 0. the build under test carries the locked engine, and the routing switch in the source is still off ------------------------
  const lock = JSON.parse(fs.readFileSync(c.lockPath, "utf8"));
  const engineCheck = ENGINE_FILES.map((f) => {
    const p = path.join(c.extDir, "pyright", f);
    const exists = fs.existsSync(p);
    return {
      file: f,
      exists,
      sha256: exists ? sha256File(p) : null,
      bytes: exists ? fs.statSync(p).size : null,
      lockSha256: lock.files[f].sha256,
      lockBytes: lock.files[f].bytes,
    };
  });
  evidence.engine = engineCheck;
  const engineOk = engineCheck.every((e) => e.exists && e.sha256 === e.lockSha256 && e.bytes === e.lockBytes);
  assertion("python-engine-in-built-extension-matches-lock", engineOk, engineCheck);
  const wiring = fs.readFileSync(path.join(c.repoRoot, "apps/extension/src/analyzer/swWiring.ts"), "utf8");
  // CIB-26: the flag is build-derived; the source default (define undefined) must be false.
  const flagPattern =
    /PYTHON_ANALYSIS_ENABLED: boolean =\s*typeof __CODEBAX_PY_ANALYSIS__ === "undefined" \? (false|true) :/;
  const flag = flagPattern.exec(wiring)?.[1] ?? "not found";
  evidence.routingFlagInSource = { file: "apps/extension/src/analyzer/swWiring.ts", PYTHON_ANALYSIS_ENABLED: flag };
  assertion("python-routing-flag-still-false-in-source", flag === "false", evidence.routingFlagInSource);
  if (!engineOk) {
    state(
      "python-browser-run",
      "NOT_RUN",
      "the built extension does not carry the locked engine: nothing was sent to the worker",
    );
    return { productionTargetIds, afterClose: async () => {} };
  }

  // ---- helpers ---------------------------------------------------------------------------------------------------------------------
  const attachFrom = c.attachLog.length;
  const prodSessionOf = () =>
    [...sessions.entries()].find(
      ([, s]) => !s.detached && s.ready && s.type === "worker" && s.url === workerUrl && s.parent === c.offSession,
    )?.[0];
  const adoptProduction = async () => {
    const id = await c.waitFor("production worker session", () => prodSessionOf(), 20_000);
    const rec = sess(id);
    rec.production = true;
    productionTargetIds.add(rec.targetId);
    return id;
  };
  const constructions = () =>
    countWorkerConstructions(c.attachLog, { scriptUrl: workerUrl, parentSessionId: c.offSession, since: attachFrom });
  const analysisInput = (identity) => JSON.stringify({ files: PY_FILES, identity, probePaths: NON_PYTHON });
  const decodeAll = (r) =>
    Object.values(r.shards).map((b64) => decodeShard(new Uint8Array(Buffer.from(b64, "base64"))));
  const heapOf = async (session, label) => {
    const out = { label, tMs: now() };
    const usage = async () => {
      try {
        const u = await cdp.send("Runtime.getHeapUsage", {}, session, 15_000);
        return { usedSize: u.usedSize, totalSize: u.totalSize };
      } catch (e) {
        return { error: e.message };
      }
    };
    out.beforeGc = await usage();
    try {
      await cdp.send("HeapProfiler.enable", {}, session, 15_000);
      await cdp.send("HeapProfiler.collectGarbage", {}, session, 60_000);
      out.gc = "collected";
    } catch (e) {
      out.gc = `unsupported or failed: ${e.message}`;
    }
    out.afterGc = await usage();
    try {
      const m = await cdp.send("Performance.getMetrics", {}, session, 15_000);
      const g = (n) => m.metrics.find((x) => x.name === n)?.value ?? null;
      out.performanceMetrics = { JSHeapUsedSize: g("JSHeapUsedSize"), JSHeapTotalSize: g("JSHeapTotalSize") };
    } catch (e) {
      out.performanceMetrics = `unsupported or failed: ${e.message}`;
    }
    out.usedBytes = out.afterGc.usedSize ?? out.beforeGc.usedSize ?? out.performanceMetrics?.JSHeapUsedSize ?? null;
    return out;
  };
  const offscreenHeap = async (label) => {
    try {
      const m = await cdp.send("Performance.getMetrics", {}, c.offSession, 15_000);
      const g = (n) => m.metrics.find((x) => x.name === n)?.value ?? null;
      return { label, JSHeapUsedSize: g("JSHeapUsedSize"), JSHeapTotalSize: g("JSHeapTotalSize") };
    } catch (e) {
      return { label, error: e.message };
    }
  };

  // ---- 1-3. three sequential analyses in ONE worker ----------------------------------------------------------------------------------
  evidence.offscreenHeap = [await offscreenHeap("before-first-python-analysis")];
  const runs = [];
  const workerHeap = [];
  const contextCounts = [];
  const constructionCounts = [];
  let prodSession;
  for (let i = 1; i <= 3; i++) {
    c.setPhase(`python-analysis-${i}`);
    const t0 = Date.now();
    const r = await sw(`globalThis.__cbx.analyzePython(${analysisInput(PY_IDENTITY)})`);
    r.wallMs = Date.now() - t0;
    runs.push(r);
    if (i === 1) prodSession = await adoptProduction();
    workerHeap.push(await heapOf(prodSession, `worker-after-analysis-${i}`));
    evidence.offscreenHeap.push(await offscreenHeap(`offscreen-after-analysis-${i}`));
    contextCounts.push(await contexts());
    constructionCounts.push(constructions().count);
  }
  const prodTargetId = sess(prodSession).targetId;
  evidence.analyses = runs.map((r) => ({
    reply: r.reply,
    wallMs: r.wallMs,
    shardPaths: Object.keys(r.shards).sort(),
    absent: r.absent,
    storeEntries: r.storeEntries,
    analyzer: r.analyzer,
  }));

  // (a) construction and CSP during the analyses
  const built = constructions();
  const foreign = foreignConstructions(c.attachLog, {
    scriptUrl: workerUrl,
    parentSessionId: c.offSession,
    since: attachFrom,
  });
  evidence.workerConstruction = {
    scriptUrl: workerUrl,
    afterEachAnalysis: constructionCounts,
    targetIds: built.targetIds,
    foreign,
  };
  assertion(
    "python-worker-constructed-once-from-pyWorker-js-by-the-offscreen-document",
    constructionCounts.length === 3 && constructionCounts.every((n) => n === 1) && foreign.length === 0,
    evidence.workerConstruction,
  );
  const analysisViolations = violations.filter((v) => /^python-analysis-\d$/.test(v.phase));
  assertion(
    "python-no-csp-violation-during-the-analyses",
    analysisViolations.length === 0,
    analysisViolations.slice(0, 10),
  );
  const workerScript = responses.find((r) => r.url === workerUrl);
  if (workerScript === undefined) {
    state(
      "python-worker-script-served-csp",
      "NOT_VERIFIED",
      "no Network.responseReceived for pyWorker.js was observed on any attached session",
    );
  } else if (workerScript.csp === null) {
    state("python-worker-script-served-csp", "NOT_VERIFIED", {
      observed: workerScript,
      note: "the worker script response carried no content-security-policy header in this observation",
    });
  } else {
    assertion("python-worker-script-served-with-the-manifest-csp", workerScript.csp.includes(c.expectedCsp), {
      observed: workerScript,
    });
  }
  const engineRequests = network.filter(
    (n) => n.targetId === prodTargetId && /\/pyright\/(?:codebaxEngine|typeshed-stdlib)\.js$/.test(n.url),
  );
  const engineResponses = responses.filter((r) => /\/pyright\/(?:codebaxEngine|typeshed-stdlib)\.js$/.test(r.url));
  evidence.engineLoad = {
    networkRequestsOnWorker: engineRequests.map((n) => ({ url: n.url, type: n.type })),
    responses: engineResponses.map((r) => ({ url: r.url, status: r.status, target: r.targetType })),
  };
  const sameOrigin = [...engineRequests.map((n) => n.url), ...engineResponses.map((r) => r.url)].every((u) =>
    u.startsWith(`chrome-extension://${c.extensionId}/`),
  );
  const completes = runs.every((r) => r.reply.status === "complete");
  assertion(
    "python-worker-imported-engine-and-typeshed-from-the-extension-origin",
    completes && sameOrigin && engineResponses.every((r) => r.status === 200),
    {
      NOTE: "the worker throws without BOTH engine globals, so a complete verdict is itself evidence that both importScripts calls succeeded; the bytes are the lock's (python-engine-in-built-extension-matches-lock)",
      completeVerdicts: runs.map((r) => r.reply.status),
      ...evidence.engineLoad,
    },
  );
  if (engineRequests.length === 0)
    state(
      "python-worker-importscripts-network-events",
      "NOT_VERIFIED",
      "no Network event for the two importScripts URLs was visible on the worker session; the evidence is the complete verdict plus the locked bytes",
    );

  // (b) the semantic result, from the real store, decoded independently
  const decoded = runs.map(decodeAll);
  const shards = decoded[0];
  const first = runs[0];
  assertion(
    "python-analysis-complete-through-real-messaging",
    first.reply.status === "complete" &&
      first.reply.cached === true &&
      first.reply.indexed === PY_SOURCE_PATHS.length &&
      first.reply.skipped === 0,
    {
      reply: first.reply,
      expectedIndexed: PY_SOURCE_PATHS.length,
      analyzer: first.analyzer,
    },
  );
  assertion(
    "python-shards-published-for-every-python-file-and-no-other",
    JSON.stringify(Object.keys(first.shards).sort()) === JSON.stringify([...PY_SOURCE_PATHS].sort()) &&
      NON_PYTHON.every((p) => first.absent.includes(p)),
    { shards: Object.keys(first.shards).sort(), absent: first.absent },
  );
  const defs = evaluateDefinitions(shards);
  evidence.definitions = defs;
  assertion(
    "python-definition-positions",
    defs.every((r) => r.ok),
    defs,
  );
  const ext = evaluateExternal(shards);
  assertion(
    "python-stdlib-import-is-external",
    ext.every((r) => r.ok),
    ext,
  );
  const refs = evaluateReferences(shards);
  evidence.references = refs;
  assertion("python-reference-positions-exact-set", refs.ok, refs);
  const gap = evaluateAllStringGap(shards);
  evidence.allStringGap = {
    ...gap,
    NOTE: "a KNOWN, measured engine gap (behaviour.ts): __all__ string entries have no occurrence. Recorded as a gap, never as support.",
  };
  assertion("python-all-string-entry-gap-unchanged", gap.ok, evidence.allStringGap);
  const identical = runs.every((r) => JSON.stringify(r.shards) === JSON.stringify(first.shards));
  assertion("python-repeated-analyses-are-byte-identical", identical, {
    runs: runs.length,
    shardBytesEqual: identical,
  });
  evidence.decodedOccurrenceCount = shards.map((s) => ({ file: s.file, occurrences: s.occurrences.length }));

  // (c) negative control from INSIDE the production worker, (d) isolation flags
  const probe = PROBES[0];
  const phaseNeg = "python-worker-negative-control";
  c.EXPECTED_BLOCK_PHASES.add(phaseNeg);
  c.setPhase(phaseNeg);
  const probePath = "/py-worker/fetch";
  const hitsBefore = fixtureHits.get(probePath) ?? 0;
  const raw = await c.evalIn(prodSession, probeSource(probe, `${c.fixtureOrigin}${probePath}`), { awaitPromise: true });
  const parsed = parseProbeResult(raw);
  await sleep(900);
  const hits = (fixtureHits.get(probePath) ?? 0) - hitsBefore;
  const signals = matchingCspSignals(violations, {
    phase: phaseNeg,
    targetId: prodTargetId,
    directives: probe.directives,
  });
  const verdict = classifyProbe({
    expected: "blocked",
    hits,
    cspSignals: signals.length,
    ran: parsed.ran,
    rejected: parsed.ran && isRejectedOutcome(parsed.outcome),
    requireCspSignal: true,
  });
  evidence.workerNegativeControl = {
    probe: probe.id,
    outcomeInWorker: parsed.outcome,
    serverHits: hits,
    cspSignalCount: signals.length,
    cspSignalChannels: [...new Set(signals.map((v) => v.channel))],
    verdict,
  };
  assertion(
    "python-worker-fetch-to-local-server-csp-blocked",
    verdict === "BLOCKED_WITH_CSP_SIGNAL" && hits === 0,
    evidence.workerNegativeControl,
  );
  c.setPhase("python-after-negative-control");
  const prodNetwork = network.filter((n) => productionTargetIds.has(n.targetId));
  const undeclared = prodNetwork.filter(
    (n) => !classifyUrl(n.url, { extensionId: c.extensionId, fixtureOrigin: c.fixtureOrigin }, n.targetType).allowed,
  );
  const nonExtension = prodNetwork.filter((n) => !n.url.startsWith(`chrome-extension://${c.extensionId}/`));
  evidence.workerNetwork = {
    total: prodNetwork.length,
    nonExtensionOrigin: nonExtension.map((n) => ({ phase: n.phase, url: n.url })),
  };
  assertion(
    "python-worker-requests-only-extension-origin-or-the-declared-control",
    undeclared.length === 0 &&
      nonExtension.every((n) => n.phase === phaseNeg && n.url === `${c.fixtureOrigin}${probePath}`),
    { undeclared: undeclared.slice(0, 5), ...evidence.workerNetwork },
  );
  const iso = JSON.parse(
    await c.evalIn(
      prodSession,
      `JSON.stringify({ crossOriginIsolated: self.crossOriginIsolated, sharedArrayBuffer: typeof SharedArrayBuffer, location: String(self.location) })`,
    ),
  );
  const isolationHeaders = responses
    .filter((r) => /\/(?:offscreen\.html|pyWorker\.js|background\.js)$/.test(r.url))
    .map((r) => ({ url: r.url, coop: r.coop ?? null, coep: r.coep ?? null, corp: r.corp ?? null }));
  evidence.workerIsolation = {
    ...iso,
    servedIsolationHeaders: isolationHeaders,
    NOTE: "MEASURED. ADR-0010 assumed a worker with no SharedArrayBuffer. Observed in this Chrome: crossOriginIsolated is false and the SharedArrayBuffer constructor is still exposed (extension contexts are not gated on cross-origin isolation the way web pages are). The assumption is contradicted as worded; what the product depends on is that no SAB-backed view is ever sent (driver, runner and worker entry refuse non-ArrayBuffer views, pinned by unit tests) and that no isolation headers are added.",
  };
  assertion("python-worker-not-cross-origin-isolated", iso.crossOriginIsolated === false, {
    crossOriginIsolated: iso.crossOriginIsolated,
  });
  assertion(
    "python-no-coop-coep-served-with-extension-documents-or-worker",
    isolationHeaders.length > 0 && isolationHeaders.every((h) => h.coop === null && h.coep === null),
    isolationHeaders,
  );
  state("python-worker-sharedarraybuffer", "MEASURED", {
    typeofSharedArrayBuffer: iso.sharedArrayBuffer,
    contradictsAdr0010Assumption: iso.sharedArrayBuffer !== "undefined",
    engineRanCorrectlyUnderThisState: completes && defs.every((r) => r.ok),
  });
  state(
    "python-driver-refuses-sharedarraybuffer-views-in-real-chrome",
    "NOT_VERIFIED",
    "the refusal is pinned by unit tests only; no SAB-backed view was sent to the real worker in this run",
  );

  // (f) memory: report only
  evidence.workerHeap = {
    NOTE: "REPORT ONLY, no threshold. Hosted Linux, JS heap of the one worker after a forced GC (beforeGc kept). Nothing in the product disposes the previous Program; growth across the sequential analyses of ONE worker is what this shows.",
    samples: workerHeap,
    growth: growthTable(workerHeap),
  };
  state("python-worker-memory", "REPORTED", {
    postGcUsedBytes: workerHeap.map((h) => h.usedBytes),
    totalDeltaBytes: evidence.workerHeap.growth.totalDelta,
  });

  // (g) the document stayed while the lease was held
  c.setPhase("python-lifecycle");
  assertion(
    "python-offscreen-document-stays-while-the-lease-is-held",
    contextCounts.every((n) => n === 1),
    { contextsAfterEachAnalysis: contextCounts },
  );

  // ---- (e) cancel while the worker is held inside the job's message handler -------------------------------------------------------------
  c.setPhase("python-cancel");
  const storeBeforeCancel = runs[2].storeEntries;
  await cdp.send("Debugger.enable", {}, prodSession, 15_000);
  const pausedFrom = c.pausedLog.length;
  await cdp.send("Debugger.pause", {}, prodSession, 15_000);
  await sw(`globalThis.__cbx.startPython(${JSON.stringify({ files: PY_FILES, identity: PY_CANCEL_IDENTITY })})`);
  const paused = await c
    .waitFor(
      "worker paused inside the job",
      () => c.pausedLog.slice(pausedFrom).find((p) => p.sessionId === prodSession),
      45_000,
    )
    .catch(() => null);
  const cancelAt = now();
  const cancel = await sw("globalThis.__cbx.cancelPython()");
  const rec = sess(prodSession);
  let resumedByHarness = false;
  const detachedWithin = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (rec.detached !== undefined) return true;
      await sleep(25);
    }
    return rec.detached !== undefined;
  };
  let terminated = await detachedWithin(5_000);
  if (!terminated) {
    // A worker stopped by the debugger may not run its termination until it is resumed: that is the harness's doing, not the product's.
    resumedByHarness = true;
    await cdp.send("Debugger.resume", {}, prodSession, 10_000).catch(() => {});
    terminated = await detachedWithin(RELEASE_BUDGET_MS);
  }
  const terminatedAfterMs = rec.detached === undefined ? null : rec.detached - cancelAt;
  const livePyWorkers = (await cdp.send("Target.getTargets")).targetInfos.filter(
    (t) => t.type === "worker" && t.url === workerUrl,
  );
  const ack = ackVerdict({ outcome: cancel.outcome, ackMs: cancel.ackMs });
  evidence.cancelPaused = {
    NOTE: "the worker was held by the debugger at the first statement of the job's message handler: the job was in flight inside the worker and the engine had not started. This measures cancel + terminate of a job in flight; it does NOT measure terminating a worker that is CPU-busy inside the engine (see cancelBusy).",
    pausedObserved: paused !== null,
    pausedAt: paused,
    cancel,
    ackVerdict: ack,
    ackBudgetMs: ACK_BUDGET_MS,
    workerDetachedAfterCancelMs: terminatedAfterMs,
    releaseBudgetMs: RELEASE_BUDGET_MS,
    harnessResumedDebuggerBeforeTermination: resumedByHarness,
    pyWorkerTargetsAliveAfter: livePyWorkers.length,
  };
  if (paused === null)
    state(
      "python-cancel-job-was-in-flight-in-the-worker",
      "NOT_VERIFIED",
      "the debugger pause was not observed within 45 s: the cancel below was still measured but it is not shown to be mid-job",
    );
  else
    assertion("python-cancel-job-was-in-flight-in-the-worker", true, {
      reason: paused.reason,
      topFrame: paused.topFrame,
    });
  assertion("python-cancel-ack-within-250ms", ack === "WITHIN_BUDGET", {
    ackVerdict: ack,
    outcome: cancel.outcome,
    ackMs: cancel.ackMs,
    clientMs: cancel.clientMs,
    budgetMs: ACK_BUDGET_MS,
  });
  assertion(
    "python-cancel-worker-terminated-within-30s",
    terminated && terminatedAfterMs !== null && terminatedAfterMs <= RELEASE_BUDGET_MS && livePyWorkers.length === 0,
    {
      terminatedAfterMs,
      budgetMs: RELEASE_BUDGET_MS,
      resumedByHarness,
      pyWorkerTargetsAlive: livePyWorkers.length,
    },
  );
  assertion(
    "python-cancel-released-without-the-client-forcing-the-document-down",
    cancel.forceReleasedByClient === 0 && (await contexts()) === 1,
    { forceReleasedByClient: cancel.forceReleasedByClient },
  );
  assertion(
    "python-cancel-job-ends-cancelled-and-publishes-no-result",
    cancel.jobVerdict === "unavailable/cancelled" && cancel.resultMessagesAfterCancel === 0,
    { jobVerdict: cancel.jobVerdict, resultMessagesAfterCancel: cancel.resultMessagesAfterCancel },
  );

  // ---- a fresh worker answers the next job; the cancelled job left nothing in the store ------------------------------------------------
  c.setPhase("python-analysis-after-cancel");
  const after = await sw(`globalThis.__cbx.analyzePython(${analysisInput(PY_RESPAWN_IDENTITY)})`);
  const respawnSession = await adoptProduction();
  const afterDefs = evaluateDefinitions(decodeAll(after));
  const afterConstructions = constructions();
  assertion(
    "python-worker-respawns-after-cancel-and-answers-correctly",
    after.reply.status === "complete" &&
      afterDefs.every((r) => r.ok) &&
      afterConstructions.count === 2 &&
      respawnSession !== prodSession,
    {
      reply: after.reply,
      definitionsOk: afterDefs.every((r) => r.ok),
      workerConstructionsInTotal: afterConstructions.count,
    },
  );
  assertion("python-cancelled-job-published-nothing-to-the-store", after.storeEntries === storeBeforeCancel + 1, {
    storeEntriesBeforeCancel: storeBeforeCancel,
    storeEntriesAfterRespawnAnalysis: after.storeEntries,
  });
  const respawnHeap = await heapOf(respawnSession, "worker-2-after-first-analysis");
  evidence.workerHeap.respawnedWorker = respawnHeap;
  contextCounts.push(await contexts());

  // ---- cancel while the engine is demonstrably busy (no debugger): CDP stops answering on the worker session ---------------------------------
  c.setPhase("python-cancel-busy");
  const BUSY_IDENTITY = { ...PY_IDENTITY, sha: "13579bdf13579bdf13579bdf13579bdf13579bdf" };
  await sw(`globalThis.__cbx.startPython(${JSON.stringify({ files: pyBusyFiles(), identity: BUSY_IDENTITY })})`);
  let busy = false;
  const busyEnd = Date.now() + 20_000;
  while (Date.now() < busyEnd && !busy) {
    const answered = await cdp
      .send("Runtime.evaluate", { expression: "1", returnByValue: true }, respawnSession, 60)
      .then(
        () => true,
        () => false,
      );
    if (!answered) busy = true;
    else await sleep(25);
  }
  const busyRec = sess(respawnSession);
  const busyCancelAt = now();
  const busyCancel = await sw("globalThis.__cbx.cancelPython()");
  const busyTerminatedAfter = await (async () => {
    const end = Date.now() + RELEASE_BUDGET_MS;
    while (Date.now() < end) {
      if (busyRec.detached !== undefined) return busyRec.detached - busyCancelAt;
      await sleep(25);
    }
    return null;
  })();
  const busyAck = ackVerdict({ outcome: busyCancel.outcome, ackMs: busyCancel.ackMs });
  evidence.cancelBusy = {
    NOTE: "no debugger: the worker was shown busy by a CDP evaluate that went unanswered for 60 ms, then the production client cancelled. If the job had already finished, `busyObserved` is false and `outcome` is not-running.",
    busyObserved: busy,
    cancel: busyCancel,
    ackVerdict: busyAck,
    workerDetachedAfterCancelMs: busyTerminatedAfter,
  };
  if (!busy || busyCancel.outcome === "not-running") {
    state("python-cancel-while-engine-busy", "NOT_VERIFIED", {
      busyObserved: busy,
      outcome: busyCancel.outcome,
      note: "the job was not shown to be CPU-busy when the cancel arrived",
    });
  } else {
    assertion(
      "python-cancel-while-engine-busy-ack-and-termination",
      busyAck === "WITHIN_BUDGET" && busyTerminatedAfter !== null && busyTerminatedAfter <= RELEASE_BUDGET_MS,
      evidence.cancelBusy,
    );
  }
  contextCounts.push(await contexts());
  evidence.contextsAfterEachStep = contextCounts;
  assertion(
    "python-offscreen-document-stays-through-cancels-and-respawn",
    contextCounts.every((n) => n === 1),
    { contextCounts },
  );
  state(
    "python-cancel-memory-release",
    "NOT_VERIFIED",
    "only the termination of the worker target is observed; the release of its memory to the OS is not measured",
  );

  // The rest of the run (egress probes of its own, the allowlist probes) must not pick a production worker up as its own.
  c.setPhase("post-python");
  evidence.constructionsTotal = constructions();

  return {
    productionTargetIds,
    /** After run.mjs released its lease and the document closed: the production worker goes with the document. */
    async afterClose() {
      const alive = [...sessions.values()].filter((s) => s.production && s.detached === undefined);
      const end = Date.now() + 15_000;
      while (Date.now() < end && [...sessions.values()].some((s) => s.production && s.detached === undefined))
        await sleep(50);
      const left = [...sessions.values()].filter((s) => s.production && s.detached === undefined);
      assertion("python-worker-released-when-the-offscreen-document-closes", left.length === 0, {
        aliveBeforeWait: alive.length,
        aliveAfterWait: left.length,
      });
      report.python = { status: "RAN", evidenceFile: "python-evidence.json", states };
    },
  };
}
