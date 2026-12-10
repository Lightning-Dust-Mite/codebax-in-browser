// The github.com fixture phase of the hosted real-Chrome verification (CIB-38). Loads a GitHub blob page fixture at
// https://github.com/<owner>/<repo>/blob/<40-hex sha>/<path> in the page of the real Chrome that has the BUILT extension loaded. The page is
// served by CDP Fetch.fulfillRequest (the browser never leaves the machine: the resolver rule still fails every other name) with a
// GitHub-like CSP header, and checks what exists TODAY on main:
//   - the content-script bootstrap ran in an isolated world of this extension,
//   - DORMANCY: no request or script for /lazy.js before a trusted intent (including: a page-script synthetic event, a trusted pointer
//     outside the code lines),
//   - DELIVERY: lazy.js is loaded exactly once after a trusted Input.dispatchMouseEvent with a modifier over the code lines, and a second
//     intent adds nothing; it runs in the SAME isolated world as the bootstrap,
//   - no CSP block of the lazy import; every CSP signal of the phase is recorded in the evidence.
// A dormancy claim is only made on observation channels shown to see lazy.js after the intent (ghLib.evaluateDormancy).
// Steps that need unwired controllers are reported NOT_VERIFIED (ghLib.DEFERRED_STEPS), never PASS. Timings here are observation windows,
// not measurements; nothing is a device or CPU-throttle claim.

import fs from "node:fs";
import path from "node:path";
import { runPhaseExtras } from "./extras.mjs";
import { FILES, IDENTITY, locate, PARTIAL_FILES, PARTIAL_IDENTITY, TIER_A_CLICK } from "./fixture.mjs";
import {
  addedNames,
  allowedCategory,
  buildBlobPage,
  centreOf,
  classifyGithubRequest,
  closedNoticeFromTree,
  closedPanelFromTree,
  DEFERRED_STEPS,
  definitionModifier,
  EXPECTED_PAGE_CSP,
  evaluateDelivery,
  evaluateDormancy,
  fixtureApiAnswer,
  isLazyUrl,
  judgeClickNavigation,
  judgeCsp,
  lazyNetworkRequests,
  MOD,
  OTHER_SHA,
  REDIRECT_REPO_ID,
  pickIsolatedContext,
  splitReplayedSignals,
  tokenPointExpression,
  UI_STATE_EXPRESSION,
  unhandledGithubRequests,
} from "./ghLib.mjs";
import { createProgressSampler, createTarballHold } from "./indexProgress.mjs";
import { decodeShard } from "./lib.mjs";
import {
  cardsFromTree,
  judgeFinishedIndex,
  judgeIndexOffer,
  judgeNextClickResult,
  judgeNoCards,
  judgePartialClickText,
  judgeTierALabel,
  judgeTierARaw,
  unexpectedPartialRequests,
} from "./partialFixture.mjs";
import { PY_FLOWS, pyJourneyFixture, pyTarballHolds, runPyJourneyFlow } from "./pyJourney.mjs";
import { ROW_ASSERTION, runRowClick } from "./rowClick.mjs";
import { checkManifest, makeShooter } from "./shots.mjs";
import { tarGz } from "./tarball.mjs";

export const GITHUB_PHASE = "github-fixture";
const FIXTURE_FILE = "src/main.ts";
// CIB-97: the child run of run.mjs executes this whole phase against a copy of the build whose SERVE_PARTIAL_TIER_A literal was flipped ON
// (run.mjs tierAOnRun). Then a Tier A click on the partial fixture is a labelled hit with an Open action; with the shipped OFF build it is
// the partial-index message.
const TIER_A_ON = process.env.CBX_TIER_A_CHILD === "1";
const INTENT_LINE = 4; // `c.inc(add(1, 2));`
// CIB-99: two more commits of the fixture repository for the index flow (a real job per commit: the worker downloads the harness's tarball).
// CIB-103: a third commit for flow 3 (Escape on the finished view, progress sampling, screenshots). Its tarball carries many small extra
// source files so the real job runs long enough for several distinct "Indexing N of M files" states to be observable.
const INDEX_SHAS = ["5".repeat(40), "6".repeat(40), "7".repeat(40)];
const PROGRESS_FILLER_FILES = 400;
const progressFiles = () => ({
  ...PARTIAL_FILES,
  ...Object.fromEntries(
    Array.from({ length: PROGRESS_FILLER_FILES }, (_, i) => [
      `src/gen/f${i}.ts`,
      `export const v${i} = ${i};\nexport function g${i}(x: number): number {\n  return x + v${i};\n}\n`,
    ]),
  ),
});
const BUDGET_WINDOW_MS = 61_000;
// CIB-103: the Python user journey (pyJourney.mjs) runs only in the PY_VERIFY run, the one harness run whose build routes Python. It adds
// two more commits of the fixture repository (Python files, no stored snapshot) to the fake API, the tarballs and the pages.
const PY_JOURNEY = process.env.PY_VERIFY === "1";
const PY_JOURNEY_FIXTURE = PY_JOURNEY ? pyJourneyFixture(IDENTITY) : null;
const PY_SHAS = PY_JOURNEY_FIXTURE?.shas ?? [];

/**
 * @returns {Promise<{ allowedCategory(entry): string|null }>} the network allowance run.mjs applies to this phase's requests
 */
export async function runGithubPhase(ctx) {
  const { cdp, sleep, now, assertion, report, sessions, violations, network, failures, evalIn, waitFor, setPhase } =
    ctx;
  setPhase(GITHUB_PHASE);
  const page = buildBlobPage({ ...IDENTITY, path: FIXTURE_FILE, source: FILES[FIXTURE_FILE] });
  const evidence = {
    schema: 1,
    fixtureUrl: page.url,
    cspNote: "dated approximation of GitHub's header (ghLib.GITHUB_CSP); NOT a capture of the live policy",
    steps: [],
    informational: {
      NOTE: "Observation windows and attempt counts only. No timing is asserted and none is a device or CPU-throttle measurement.",
    },
  };
  report.github = evidence;
  const step = (id, status, detail) => evidence.steps.push({ id, status, detail });
  const handled = []; // every request the harness answered
  const handledIds = new Set();
  const contexts = [];
  const scripts = [];
  const pageResponses = [];
  const exceptions = [];
  const state = { lazyHost: null };
  const allowance = {
    allowedCategory: (entry) =>
      entry.phase === GITHUB_PHASE
        ? allowedCategory(entry, {
            handledIds,
            lazyHost: state.lazyHost,
            extensionId: ctx.extensionId,
            apiExpect: {
              owner: IDENTITY.owner,
              repo: IDENTITY.repo,
              repoId: IDENTITY.repoId,
              tarballShas: [...INDEX_SHAS, ...PY_SHAS],
              redirectRepoIds: [REDIRECT_REPO_ID],
            },
          })
        : null,
  };

  // 1. A page target at about:blank, ready (its session's domains are enabled by run.mjs's setupSession).
  const created = await cdp.send("Target.createTarget", { url: "about:blank" });
  const pageTargetId = created.targetId;
  const pageSession = await waitFor(
    "fixture page session",
    () => [...sessions.entries()].find(([, s]) => s.targetId === pageTargetId && s.ready && !s.detached)?.[0],
    20_000,
  );

  // The worker's GitHub API, answered by the harness (Fetch interception on the worker target): only the fixture repository, only the GETs
  // the worker makes, exactly two commits. Nothing leaves the machine; every request is logged, answered or not.
  const swSession =
    [...sessions.entries()].find(
      ([, s]) =>
        s.type === "service_worker" && s.url === `chrome-extension://${ctx.extensionId}/background.js` && !s.detached,
    )?.[0] ?? null;
  const apiSpec = {
    owner: IDENTITY.owner,
    repo: IDENTITY.repo,
    repoId: IDENTITY.repoId,
    shas: [IDENTITY.sha, OTHER_SHA, PARTIAL_IDENTITY.sha, ...INDEX_SHAS, ...PY_SHAS],
  };
  const apiLog = [];
  // Extension points for extras-late (CIB-25 wrong-commit cases): documents served at extra github.com URLs, and an API answer override that
  // is consulted BEFORE the fixture's own answers. Both start empty, so no other phase changes behaviour.
  const extraPages = new Map();
  const apiOverride = { fn: null };
  const targetPage = buildBlobPage({ ...IDENTITY, path: "src/util.ts", source: FILES["src/util.ts"] });
  // A github.com page that is NOT a blob view (a repository root): the extension's route is null there and its intent trigger is detached.
  const rootPage = {
    url: `https://github.com/${IDENTITY.owner}/${IDENTITY.repo}`,
    html: `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${IDENTITY.owner}/${IDENTITY.repo}</title>${/<style>[\s\S]*?<\/style>/.exec(page.html)?.[0] ?? ""}</head>\n<body>\n<header id="repos-header"><a href="/${IDENTITY.owner}/${IDENTITY.repo}">${IDENTITY.owner}/${IDENTITY.repo}</a></header>\n<main id="repo-content">repository root (fixture)</main>\n</body>\n</html>\n`,
    headers: page.headers,
  };
  const pageB = buildBlobPage({ ...IDENTITY, sha: OTHER_SHA, path: FIXTURE_FILE, source: FILES[FIXTURE_FILE] });
  // The partial-index commit (CIB-91): the same file at the commit whose tsconfig extends a package. Its index was stored flagged partial.
  const pageP = buildBlobPage({ ...PARTIAL_IDENTITY, path: FIXTURE_FILE, source: PARTIAL_FILES[FIXTURE_FILE] });
  // CIB-99: the index flow's pages (the partial fixture's files at a commit with NO stored snapshot) and the tarball the worker downloads.
  const indexPages = INDEX_SHAS.map((sha) =>
    buildBlobPage({ ...PARTIAL_IDENTITY, sha, path: FIXTURE_FILE, source: PARTIAL_FILES[FIXTURE_FILE] }),
  );
  const tarballs = new Map(
    INDEX_SHAS.map((sha) => [
      `https://codeload.github.com/${IDENTITY.owner}/${IDENTITY.repo}/tar.gz/${sha}`,
      tarGz(`${IDENTITY.repo}-${sha}`, sha === INDEX_SHAS[2] ? progressFiles() : PARTIAL_FILES),
    ]),
  );
  for (const [url, body] of PY_JOURNEY_FIXTURE?.tarballs ?? []) tarballs.set(url, body);
  // CIB-103: flow 3's tarball response is HELD from the moment the request arrives until the progress sampler has recorded a running job card
  // (a visible Cancel button), then released, so the running state is observable without any machine-tuned sleep. The hold is one-shot per
  // URL (a retried download passes through at once), and the 30 s failsafe starts when the held request arrives (not at phase setup) and only
  // prevents a hang: without a recorded running card INDEX-003 fails. `tarballHold` is the evidence: when the request arrived, when the
  // running card was first recorded, when and why the response was released, and how many later requests for the URL passed through.
  const tarballHold = createTarballHold({ now });
  const pyHolds = PY_JOURNEY_FIXTURE === null ? new Map() : pyTarballHolds(PY_JOURNEY_FIXTURE.tarballs, now);
  const answerTarball = (params) => {
    const { url, method } = params.request;
    const hold =
      TIER_A_ON && url.endsWith(INDEX_SHAS[2])
        ? tarballHold.hold(url)
        : (pyHolds.get(url)?.hold(url) ?? Promise.resolve());
    const body = method === "GET" ? tarballs.get(url) : undefined;
    apiLog.push({
      t: now(),
      method,
      url,
      answered: body !== undefined,
      status: body === undefined ? 404 : 200,
      tarball: true,
    });
    hold
      .then(() =>
        cdp.send(
          "Fetch.fulfillRequest",
          {
            requestId: params.requestId,
            responseCode: body === undefined ? 404 : 200,
            responseHeaders: [
              { name: "content-type", value: "application/x-gzip" },
              { name: "access-control-allow-origin", value: "*" },
            ],
            body: (body ?? Buffer.from("not part of the fixture\n", "utf8")).toString("base64"),
          },
          swSession,
          20_000,
        ),
      )
      .catch((e) => apiLog.push({ t: now(), url, error: e.message }));
  };
  const answerApi = (params) => {
    if (new URL(params.request.url).hostname === "codeload.github.com") return answerTarball(params);
    const { url, method } = params.request;
    const over = apiOverride.fn === null ? null : apiOverride.fn(method, url);
    const a = over ?? fixtureApiAnswer(method, url, apiSpec);
    apiLog.push({ t: now(), method, url, answered: a !== null, status: a?.status ?? 404 });
    cdp
      .send(
        "Fetch.fulfillRequest",
        {
          requestId: params.requestId,
          responseCode: a?.status ?? 404,
          responseHeaders: [
            { name: "content-type", value: "application/json; charset=utf-8" },
            { name: "access-control-allow-origin", value: "*" },
            ...(over?.headers ?? []),
          ],
          body: Buffer.from(JSON.stringify(a?.body ?? { message: "not part of the fixture" }), "utf8").toString(
            "base64",
          ),
        },
        swSession,
        20_000,
      )
      .catch((e) => apiLog.push({ t: now(), url, error: e.message }));
  };

  const prev = cdp.onEvent;
  try {
    // Phase listener on top of run.mjs's collector (which still sees every event).
    cdp.onEvent = (msg) => {
      prev(msg);
      const { method, params, sessionId } = msg;
      if (method === "Fetch.requestPaused" && swSession !== null && sessionId === swSession) return answerApi(params);
      if (sessionId !== pageSession) return;
      if (method === "Fetch.requestPaused") {
        const url = params.request.url;
        const indexPage = indexPages.find((p) => p.url === url);
        const pyPage = PY_JOURNEY_FIXTURE?.pages.get(url);
        const extraPage = extraPages.get(url);
        const kind =
          pyPage !== undefined
            ? "page-python-journey"
            : extraPage !== undefined
              ? "page-other-commit"
              : url === pageB.url || url === pageP.url || indexPage !== undefined
                ? "page-other-commit"
                : classifyGithubRequest(url, page.url);
        // The definition click's target is served as the fixture's own util.ts blob page so the screenshot after it shows a real document.
        const doc =
          pyPage !== undefined
            ? pyPage
            : extraPage !== undefined
              ? extraPage
              : kind === "page"
                ? page
                : kind === "page-other-commit"
                  ? indexPage !== undefined
                    ? indexPage
                    : url === pageP.url
                      ? pageP
                      : pageB
                  : url === targetPage.url
                    ? targetPage
                    : url === rootPage.url
                      ? rootPage
                      : null;
        handled.push({
          t: now(),
          url,
          kind,
          resourceType: params.resourceType ?? null,
          networkId: params.networkId ?? null,
        });
        handledIds.add(params.requestId);
        if (params.networkId) handledIds.add(params.networkId);
        const answer =
          doc !== null
            ? {
                responseCode: 200,
                responseHeaders: doc.headers,
                body: Buffer.from(doc.html, "utf8").toString("base64"),
              }
            : {
                responseCode: 404,
                responseHeaders: [{ name: "content-type", value: "text/plain" }],
                body: Buffer.from("not part of the fixture\n", "utf8").toString("base64"),
              };
        cdp
          .send("Fetch.fulfillRequest", { requestId: params.requestId, ...answer }, pageSession, 20_000)
          .catch((e) => handled.push({ t: now(), url, kind: "fulfill-failed", error: e.message }));
      } else if (method === "Runtime.executionContextCreated") contexts.push(params.context);
      else if (method === "Debugger.scriptParsed")
        scripts.push({
          t: now(),
          url: params.url,
          executionContextId: params.executionContextId,
          scriptId: params.scriptId,
        });
      else if (method === "Network.responseReceived" && params.response.url === page.url)
        pageResponses.push({ status: params.response.status, headers: params.response.headers });
      else if (method === "Runtime.exceptionThrown")
        exceptions.push({
          t: now(),
          executionContextId: params.exceptionDetails.executionContextId,
          text: `${params.exceptionDetails.text} ${params.exceptionDetails.exception?.description ?? ""}`.slice(0, 300),
        });
    };

    await cdp.send(
      "Fetch.enable",
      { patterns: [{ urlPattern: "https://github.com/*", requestStage: "Request" }] },
      pageSession,
    );
    if (swSession !== null)
      await cdp.send(
        "Fetch.enable",
        {
          patterns: [
            { urlPattern: "https://api.github.com/*", requestStage: "Request" },
            { urlPattern: "https://codeload.github.com/*", requestStage: "Request" },
          ],
        },
        swSession,
        20_000,
      );
    await cdp.send("Debugger.enable", {}, pageSession);
    await cdp.send("Page.bringToFront", {}, pageSession).catch(() => {});
    const evalPage = (expression, extra = {}) => evalIn(pageSession, expression, extra);

    // 2. Navigate and wait for the document. The mark below splits observations into before / after the intent.
    await cdp.send("Page.navigate", { url: page.url }, pageSession);
    await waitFor(
      "fixture document",
      async () => {
        try {
          return (
            (await evalPage(`location.href === ${JSON.stringify(page.url)} && document.readyState === "complete"`)) ===
            true
          );
        } catch {
          return false;
        }
      },
      30_000,
    );
    const dom = await evalPage(`({
    href: location.href,
    lines: document.querySelectorAll(".react-code-lines .react-file-line").length,
    cursorArea: document.querySelector("#read-only-cursor-text-area") !== null,
    embeddedScripts: document.querySelectorAll('script[type="application/json"][data-target="react-app.embeddedData"]').length,
    hint: (() => { try { const r = JSON.parse(document.querySelector('script[data-target="react-app.embeddedData"]').textContent).payload.codeViewLayoutRoute; return { sha: r.refInfo.currentOid, path: r.path }; } catch { return null; } })(),
  })`);
    const docResponse = pageResponses.find((r) => r.status === 200);
    const servedCsp = Object.entries(docResponse?.headers ?? {}).find(
      ([k]) => k.toLowerCase() === "content-security-policy",
    )?.[1];
    assertion(
      "github-fixture-served-by-fetch-fulfill",
      dom.href === page.url &&
        dom.lines === page.lineCount &&
        dom.cursorArea &&
        dom.embeddedScripts === 1 &&
        dom.hint?.sha === IDENTITY.sha &&
        dom.hint?.path === FIXTURE_FILE &&
        handled.some((h) => h.kind === "page") &&
        typeof servedCsp === "string" &&
        servedCsp.includes("default-src 'none'"),
      { dom, handled: handled.map((h) => `${h.kind} ${h.url}`), servedCspSeenByChrome: servedCsp ?? null },
    );

    // 3. Bootstrap ran: this extension's isolated world exists in the page.
    const manifestName = report.provenance.manifest?.name;
    const isolated = await waitFor(
      "extension isolated world",
      () => pickIsolatedContext(contexts, { extensionId: ctx.extensionId, extensionName: manifestName }),
      30_000,
    ).catch(() => null);
    let runtimeId = null;
    let lazyUrlFromIsolated = null;
    if (isolated !== null) {
      const r = await evalPage(`({ id: chrome.runtime.id, lazy: chrome.runtime.getURL("/lazy.js") })`, {
        contextId: isolated.id,
      }).catch(() => null);
      runtimeId = r?.id ?? null;
      lazyUrlFromIsolated = r?.lazy ?? null;
    }
    try {
      state.lazyHost = lazyUrlFromIsolated === null ? null : new URL(lazyUrlFromIsolated).host;
    } catch {
      state.lazyHost = null;
    }
    const contentScripts = scripts.filter(
      (s) => isolated !== null && s.executionContextId === isolated.id && /content-scripts\/.*\.js$/.test(s.url),
    );
    evidence.informational.isolatedWorld = {
      context:
        isolated === null
          ? null
          : { id: isolated.id, name: isolated.name, origin: isolated.origin, auxData: isolated.auxData },
      runtimeIdEqualsExtensionId: runtimeId === ctx.extensionId,
      contentScriptsParsedInIt: contentScripts.map((s) => s.url),
      lazyUrlFromRuntimeGetUrl: lazyUrlFromIsolated,
      dynamicUrlHostDiffersFromExtensionId: state.lazyHost === null ? null : state.lazyHost !== ctx.extensionId,
      allContexts: contexts.map((c) => ({ id: c.id, name: c.name, origin: c.origin, type: c.auxData?.type })),
    };
    assertion(
      "bootstrap-ran-in-extension-isolated-world",
      isolated !== null && runtimeId === ctx.extensionId && state.lazyHost !== null,
      evidence.informational.isolatedWorld,
    );

    // The bootstrap arms keydown + pointerover capture listeners on document; wait (bounded) until they are visible, else settle.
    const listenerNames = async () => {
      if (isolated === null) return null;
      try {
        const doc = await cdp.send(
          "Runtime.evaluate",
          { expression: "document", contextId: isolated.id },
          pageSession,
          20_000,
        );
        const { listeners } = await cdp.send(
          "DOMDebugger.getEventListeners",
          { objectId: doc.result.objectId },
          pageSession,
          20_000,
        );
        return listeners.map((l) => `${l.type}${l.useCapture ? "(capture)" : ""}`).sort();
      } catch {
        return null;
      }
    };
    const armed = await waitFor(
      "bootstrap listeners armed",
      async () => {
        const l = await listenerNames();
        return l?.includes("keydown(capture)") && l.includes("pointerover(capture)") ? l : null;
      },
      15_000,
    ).catch(() => null);
    if (armed === null) await sleep(2000); // listener introspection unavailable: a plain settle, reported as such
    evidence.informational.bootstrapListeners = armed ?? "UNOBSERVED (settled 2 s instead)";
    // Real screenshots for the Developer Preview docs (shots.mjs): captures of the fixture page, at three viewports, never edited.
    const shooter = makeShooter({ cdp, pageSession, outDir: ctx.outDir, sleep });
    const shoot = (step, opts) => shooter.shoot(step, opts);
    // CIB-103: real screenshots of key states of the index flow (Page.captureScreenshot as the browser rendered it; never edited). A failed
    // capture is recorded, never thrown, and no assertion depends on it.
    const goldenShots = { taken: [], failures: [] };
    evidence.informational.goldenShots = goldenShots;
    const goldenShot = async (step) => {
      try {
        const { data } = await cdp.send(
          "Page.captureScreenshot",
          { format: "png", fromSurface: true },
          pageSession,
          30_000,
        );
        const dir = path.join(ctx.outDir, "screenshots");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `golden-${step}.png`), Buffer.from(data, "base64"));
        goldenShots.taken.push(step);
      } catch (e) {
        goldenShots.failures.push({ step, error: String(e?.message ?? e).slice(0, 200) });
      }
    };
    // Only the desktop capture is taken before the intent: resizing to a narrower layout can put a code line under the parked pointer,
    // which is a real trusted pointerover and would deliver the chunk before the dormancy window is judged (seen on the first try).
    await shoot("blob-idle", { viewports: ["desktop"] });

    const globalsOf = (contextId) =>
      evalPage("Object.getOwnPropertyNames(globalThis)", contextId === undefined ? {} : { contextId }).catch(() => []);
    const isolatedGlobalsBefore = isolated === null ? [] : await globalsOf(isolated.id);
    const mainGlobalsBefore = await globalsOf();

    // 4. DORMANCY window, with negative controls. Each is a single deterministic action followed by a bounded observation window.
    let intentAt = Number.POSITIVE_INFINITY; // harness clock (ms) of the first trusted intent; set below
    const lazyObservations = () => [
      ...lazyNetworkRequests(network).map((n) => ({
        channel: "network",
        url: n.url,
        requestId: n.requestId,
        stage: n.t < intentAt ? "pre" : "post",
      })),
      ...scripts
        .filter((s) => isLazyUrl(s.url))
        .map((s) => ({ channel: "script", url: s.url, stage: s.t < intentAt ? "pre" : "post" })),
    ];
    const mouse = (type, x, y, modifiers) =>
      cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "none", buttons: 0, modifiers }, pageSession, 20_000);
    const header = { x: 20, y: 20 };
    await sleep(1500); // observation window 1: the page just sits there
    const synthetic = await evalPage(`(() => {
    const line = document.querySelector(".react-code-lines .react-file-line");
    const p = new PointerEvent("pointerover", { bubbles: true, composed: true }); line.dispatchEvent(p);
    const k = new KeyboardEvent("keydown", { key: "Alt", bubbles: true }); document.dispatchEvent(k);
    return { pointerTrusted: p.isTrusted, keyTrusted: k.isTrusted };
  })()`);
    await sleep(1200); // observation window 2: after the page-script synthetic events
    await mouse("mouseMoved", header.x, header.y, 1);
    await sleep(1200); // observation window 3: trusted pointer, modifier held, outside the code lines
    const preLazy = lazyObservations();
    evidence.informational.dormancyControls = {
      syntheticEventsIsTrusted: synthetic,
      pointerMovedOutsideCodeLines: header,
      observationWindowsMs: [1500, 1200, 1200],
      lazyObservationsBeforeIntent: preLazy.length,
    };
    step(
      "dormancy-negative-controls-ran",
      synthetic.pointerTrusted === false && synthetic.keyTrusted === false ? "PASS" : "FAIL",
      synthetic,
    );

    // 5. The trusted intent: a pointer move with Alt over a code line (pointerover is what the bootstrap listens for).
    const rect = await evalPage(
      `(() => { const r = document.querySelector('.react-code-lines #LC${INTENT_LINE}').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`,
    );
    const target = centreOf(rect);
    intentAt = now();
    let attempts = 0;
    while (attempts < 3) {
      attempts += 1;
      await mouse("mouseMoved", target.x, target.y, 1);
      const seen = await waitFor(
        "lazy.js after the intent",
        () => lazyObservations().some((o) => o.stage === "post"),
        8_000,
      ).catch(() => false);
      if (seen) break;
      await mouse("mouseMoved", header.x, header.y, 1); // leave the code lines so the next move is a fresh pointerover
      await sleep(300);
    }
    await sleep(2000); // observation window 4: late duplicates would land here
    // A second trusted intent: leave and re-enter the code lines, then a modifier-held move within them.
    await mouse("mouseMoved", header.x, header.y, 1);
    await sleep(300);
    await mouse("mouseMoved", target.x, target.y, 1);
    await mouse("mouseMoved", target.x + 3, target.y, 1);
    await sleep(1500); // observation window 5
    const all = lazyObservations();
    const delivery = evaluateDelivery(all);
    const dormancy = evaluateDormancy(all);
    evidence.informational.intent = {
      point: target,
      line: INTENT_LINE,
      modifiers: "Alt (1)",
      attempts,
      note: "attempts is the number of bounded retries needed before the chunk was observed; it is not a latency",
    };
    evidence.informational.lazyObservations = { all, counts: delivery.counts };
    assertion("dormancy-no-lazy-js-before-trusted-intent", dormancy.status === "PASS", dormancy);
    assertion("lazy-js-delivered-exactly-once-after-trusted-intent", delivery.ok, delivery);
    step("dormancy-status", dormancy.status, dormancy.reason);
    await shoot("blob-idle", { viewports: ["tablet", "mobile"] }); // after the dormancy verdict: the page shows no extension UI yet either way

    // 6. Same isolated world, what the chunk published, errors.
    const lazyScripts = scripts.filter((s) => isLazyUrl(s.url));
    if (lazyScripts.length > 0 && isolated !== null) {
      assertion(
        "lazy-js-runs-in-the-bootstrap-isolated-world",
        lazyScripts.length === 1 && lazyScripts[0].executionContextId === isolated.id,
        { lazyScripts, isolatedContextId: isolated.id },
      );
    } else {
      step(
        "lazy-js-runs-in-the-bootstrap-isolated-world",
        "NOT_VERIFIED",
        "Debugger.scriptParsed did not report lazy.js (the network channel alone cannot name the execution context)",
      );
    }
    const isolatedGlobalsAfter = isolated === null ? [] : await globalsOf(isolated.id);
    const mainGlobalsAfter = await globalsOf();
    evidence.informational.publishedByChunk = {
      isolatedWorldGlobalsAdded: addedNames(isolatedGlobalsBefore, isolatedGlobalsAfter),
      mainWorldGlobalsAdded: addedNames(mainGlobalsBefore, mainGlobalsAfter),
      note: "nothing may be published: the core handle is a closure inside the chunk (single chunk, Option A). Recomputed after the click steps below.",
    };
    evidence.informational.exceptionsInIsolatedWorld = exceptions.filter(
      (e) => isolated !== null && e.executionContextId === isolated.id,
    );
    // "chunk-body-executed" is judged by extras/chunkExecuted.mjs (listeners the running chunk leaves on the isolated document).

    // 6b. The click path of CIB-27 (needs the wired chunk). Order matters: the claims first, the Alt-click next, and the Ctrl-click that may
    // navigate the page LAST (the harness answers the permalink with a 404 document, and the page is gone afterwards).
    const platform = await evalPage("navigator.platform").catch(() => "");
    const defMod = definitionModifier(platform);
    const press = async (point, modifiers) => {
      await cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x: point.x, y: point.y, modifiers },
        pageSession,
        20_000,
      );
      for (const type of ["mousePressed", "mouseReleased"])
        await cdp.send(
          "Input.dispatchMouseEvent",
          {
            type,
            x: point.x,
            y: point.y,
            button: "left",
            buttons: type === "mousePressed" ? 1 : 0,
            clickCount: 1,
            modifiers,
          },
          pageSession,
          20_000,
        );
    };
    const clicks = async () => (await evalPage("window.__cibClicks.slice()")) ?? [];
    // The usages panel is in a closed shadow root (#250): the page expression cannot see it, the DevTools DOM domain can.
    const domPanel = async () => {
      try {
        const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true }, pageSession, 20_000);
        return closedPanelFromTree(root);
      } catch {
        return closedPanelFromTree(null);
      }
    };
    // The partial-index notice (CIB-97) is in a closed root too: its text and buttons through the same pierce tree.
    const domNotice = async () => {
      try {
        const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true }, pageSession, 20_000);
        return closedNoticeFromTree(root);
      } catch {
        return closedNoticeFromTree(null);
      }
    };
    const uiState = async () => {
      const s = await evalPage(UI_STATE_EXPRESSION).catch(() => null);
      if (s === null) return null;
      const d = await domPanel();
      return { ...s, usages: s.usages || d.usages, panelState: d.state, panelRows: d.rowIds.length };
    };
    const outsidePoint = { x: 4, y: 4 }; // the page margin: not inside the code lines and not a link
    const tokenCol = locate(FIXTURE_FILE, INTENT_LINE, "add");
    const tokenPoint = await evalPage(tokenPointExpression(INTENT_LINE, tokenCol, 3)).catch(() => null);
    evidence.informational.clickPath = {
      platform,
      definitionModifier: defMod,
      line: INTENT_LINE,
      tokenCol,
      tokenPoint,
    };
    if (tokenPoint === null) {
      for (const id of [
        "ctrl-click-in-code-lines-claimed",
        "click-outside-code-lines-left-to-the-page",
        "advanced-code-dormant-before-alt-click",
        "alt-click-claimed-in-code-lines",
        "alt-click-opens-usages",
        "no-handle-published-on-the-page",
        "click-never-navigates-to-wrong-commit",
        "click-navigates-to-exact-commit-url",
      ])
        step(id, "NOT_VERIFIED", "the token point could not be measured in the fixture page");
    } else {
      await evalPage(
        `window.__cibClicks = []; window.addEventListener("click", (e) => window.__cibClicks.push({ alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey, trusted: e.isTrusted, prevented: e.defaultPrevented }));`,
      );
      // Negative control first: a modified click outside the code lines is the page's own.
      await press(outsidePoint, defMod);
      await sleep(600);
      const outside = (await clicks()).at(-1) ?? null;
      assertion(
        "click-outside-code-lines-left-to-the-page",
        outside !== null && outside.trusted === true && outside.prevented === false,
        { outside },
      );

      // Positive control (CIB-85): the fixture reproduces live github.com, where the cursor textarea, not a code row, sits under the pointer.
      // Without this the click steps below could pass on a fixture that lets the pointer reach the rows directly.
      const topAtToken = await evalPage(
        `(() => { const e = document.elementFromPoint(${tokenPoint.x}, ${tokenPoint.y}); return e === null ? null : e.id; })()`,
      ).catch(() => null);
      assertion("fixture-textarea-overlays-the-token-point", topAtToken === "read-only-cursor-text-area", {
        topAtToken,
      });

      const uiBefore = await uiState();
      assertion(
        "advanced-code-dormant-before-alt-click",
        uiBefore !== null && !uiBefore.usages && !uiBefore.indexing && !uiBefore.stale && !uiBefore.back,
        { uiBefore },
      );

      // Definition hover: the pointer rests on the token with the definition modifier held, before ANY panel exists. If the extension shows
      // no visible affordance the capture equals blob-idle and is dropped (recorded in the manifest), never kept as a duplicate.
      await cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x: tokenPoint.x, y: tokenPoint.y, modifiers: defMod },
        pageSession,
        20_000,
      );
      await sleep(400);
      await shoot("definition-hover", { dropIfIdenticalTo: "blob-idle" });

      // Alt-click: the gesture is claimed, and the worker's answer decides what appears.
      await press(tokenPoint, MOD.alt);
      const altEntry = await waitFor(
        "the Alt-click reaches the page",
        async () => (await clicks()).find((c) => c.alt && !c.ctrl && !c.meta) ?? null,
        8_000,
      ).catch(() => null);
      assertion(
        "alt-click-claimed-in-code-lines",
        altEntry !== null && altEntry.trusted === true && altEntry.prevented === true,
        {
          altEntry,
        },
      );
      const ui = await waitFor(
        "a usages, indexing or stale view",
        async () => {
          const s = await uiState();
          return s !== null && (s.usages || s.indexing || s.stale) ? s : null;
        },
        8_000,
      ).catch(() => null);
      evidence.informational.altClickUi = ui;
      // The panel is in a CLOSED shadow root: the page's own world must NOT see it (the DevTools DOM domain above can). With no panel
      // there is nothing to judge: the row is recorded as a failure, never skipped.
      const pageView = await evalPage(UI_STATE_EXPRESSION).catch(() => null);
      assertion(
        "usages-panel-closed-to-the-page-world",
        ui?.usages === true && pageView !== null && pageView.usages === false,
        {
          panelMounted: ui?.usages === true,
          pageView,
        },
      );
      // CIB-31 producer wiring: the stored snapshot now holds CBXR and coverage, so the worker's answer for a symbol of the fixture must
      // carry rows (state usages or partial, never unknown or none with no rows). The panel is for the DISPLAYED commit only: the worker
      // refuses another sha (negative control N1 below), so rows of another commit never appear.
      // The panel mounts in "loading" first: wait for the worker's answer to replace it.
      const settled = await waitFor(
        "the usages panel leaves the loading state",
        async () => {
          const s = await uiState();
          return s?.usages === true && s.panelState !== "loading" ? s : null;
        },
        15_000,
      ).catch(() => null);
      evidence.informational.settledPanel = settled;
      assertion(
        "usages-panel-shows-rows-for-displayed-commit",
        settled !== null &&
          (settled.panelState === "usages" || settled.panelState === "partial") &&
          settled.panelRows >= 1,
        {
          panelState: settled?.panelState ?? ui?.panelState ?? null,
          panelRows: settled?.panelRows ?? ui?.panelRows ?? null,
        },
      );
      if (settled?.usages) await shoot("usages-panel"); // a real capture of the settled panel (rows, when the worker answered with them)
      step(
        "alt-click-opens-usages",
        ui?.usages ? "PASS" : "NOT_VERIFIED",
        ui === null
          ? "no view appeared within the window: the worker answered unavailable or the token had no answer in this fixture (not a pass)"
          : ui.usages
            ? `the usages panel is MOUNTED in a closed shadow root (read through the DevTools DOM domain): data-state ${ui.panelState}, ${ui.panelRows} row button(s). Mounted only: this does not say usages are shown`
            : `the Alt-click was claimed but the view was ${ui.indexing ? "the indexing offer (snapshot not indexed in this harness)" : "the stale chip"}: usages themselves are not shown`,
      );
      const mainGlobalsLater = await globalsOf();
      // __cibClicks is the harness's own click recorder (installed above), not something the chunk published.
      const published = addedNames(mainGlobalsBefore, mainGlobalsLater).filter((n) => n !== "__cibClicks");
      evidence.informational.publishedByChunk.mainWorldGlobalsAddedAfterClicks = published;
      assertion("no-handle-published-on-the-page", published.length === 0, { published });

      // Extras (extras/*.mjs): further evidence on the indexed fixture page while the chunk is loaded and the panel is open. They must leave
      // the page as they found it and must not navigate; the negative controls and the navigating definition click come after them.
      evidence.informational.extras = await runPhaseExtras(
        {
          cdp,
          sleep,
          now,
          assertion,
          step,
          evidence,
          evalPage,
          waitFor,
          pageSession,
          isolated,
          press,
          clicks,
          uiState,
          domPanel,
          shoot,
          shooter,
          tokenPoint,
          defMod,
          line: INTENT_LINE,
          tokenCol,
          fixtureFile: FIXTURE_FILE,
          identity: IDENTITY,
          sessions,
          extensionId: ctx.extensionId,
          network,
        },
        new URL("./extras/", import.meta.url),
      );

      // Negative control N1: the page's own embedded data now names ANOTHER commit than the URL. The hint is then refused, so the click
      // must send nothing, show the stale chip and navigate nowhere. The data is restored afterwards.
      const EMBEDDED = `document.querySelector('script[data-target="react-app.embeddedData"]')`;
      const originalEmbedded = await evalPage(`${EMBEDDED}.textContent`);
      const apiBeforeN1 = apiLog.length;
      await evalPage(
        `(() => { const s = ${EMBEDDED}; const j = JSON.parse(s.textContent); j.payload.codeViewLayoutRoute.refInfo.currentOid = ${JSON.stringify("f".repeat(40))}; s.textContent = JSON.stringify(j); return true; })()`,
      );
      const n1At = now();
      await press(tokenPoint, defMod);
      await sleep(2500);
      const n1Nav = judgeClickNavigation(handled, IDENTITY, n1At, []);
      const n1Ui = await uiState();
      if (n1Ui?.stale) await shoot("stale-chip");
      const n1Api = apiLog.length - apiBeforeN1;
      await evalPage(`${EMBEDDED}.textContent = ${JSON.stringify(originalEmbedded)}`);
      assertion("wrong-sha-hint-never-navigates", n1Nav.exact.length === 0 && n1Nav.wrong.length === 0, {
        n1Nav,
        newWorkerApiRequests: n1Api,
      });
      step(
        "wrong-sha-hint-refuses-with-the-stale-chip",
        n1Ui?.stale && n1Api === 0 ? "PASS" : "NOT_VERIFIED",
        `stale chip shown: ${n1Ui?.stale === true}; new worker API requests: ${n1Api}`,
      );

      // Definition click: claimed in the code lines; the document navigations after it are judged. This may navigate the page.
      const clickAt = now();
      await press(tokenPoint, defMod);
      await sleep(4000); // observation window: a navigation request, if any, lands here
      await shoot("definition-after"); // whatever the click really loaded: the target document, as the browser rendered it
      // The first modified click is the negative control outside the code lines; the definition click is the LAST one.
      const defClicks = (await clicks().catch(() => [])).filter(
        (c) => (defMod === MOD.meta ? c.meta : c.ctrl) && !c.alt,
      );
      const ctrlEntry = defClicks.length >= 2 ? (defClicks.at(-1) ?? null) : null;
      assertion(
        "ctrl-click-in-code-lines-claimed",
        ctrlEntry === null ? true : ctrlEntry.trusted === true && ctrlEntry.prevented === true,
        { ctrlEntry, note: "ctrlEntry null means the page was already replaced by the navigation (read after it)" },
      );
      const expectedUrl = `https://github.com/${IDENTITY.owner}/${IDENTITY.repo}/blob/${IDENTITY.sha}/src/util.ts`;
      const nav = judgeClickNavigation(handled, IDENTITY, clickAt, [expectedUrl]);
      evidence.informational.clickNavigation = nav;
      assertion("click-never-navigates-to-wrong-commit", nav.wrong.length === 0, nav);
      step(
        "click-navigates-to-exact-commit-url",
        nav.exact.length === 1 && nav.exact[0] === expectedUrl ? "PASS" : "NOT_VERIFIED",
        nav.exact.length === 1 && nav.exact[0] === expectedUrl
          ? `one document request to ${expectedUrl}`
          : "no navigation was observed: the worker did not answer this fixture with an indexed snapshot (not a pass; the wrong-commit assertion above still holds)",
      );

      // Negative control N2: the SAME file at ANOTHER commit. The fake API says that commit exists, but no snapshot of it is stored, so a
      // definition click must answer "not indexed" and navigate nowhere (a shard of another commit is never used).
      await cdp.send("Page.navigate", { url: pageB.url }, pageSession);
      const bReady = await waitFor(
        "the other-commit fixture document",
        async () => {
          try {
            return (
              (await evalPage(
                `location.href === ${JSON.stringify(pageB.url)} && document.readyState === "complete"`,
              )) === true
            );
          } catch {
            return false;
          }
        },
        30_000,
      ).catch(() => false);
      if (!bReady)
        step("other-commit-snapshot-never-navigates", "NOT_VERIFIED", "the other-commit fixture page did not load");
      else {
        await mouse("mouseMoved", header.x, header.y, 1);
        await sleep(300);
        const rectB = await evalPage(
          `(() => { const r = document.querySelector('.react-code-lines #LC${INTENT_LINE}').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`,
        );
        const targetB = centreOf(rectB);
        await mouse("mouseMoved", targetB.x, targetB.y, 1);
        await sleep(3000); // the chunk loads and asks for the shard of THIS commit
        const tokenPointB = await evalPage(tokenPointExpression(INTENT_LINE, tokenCol, 3)).catch(() => null);
        const apiBeforeB = apiLog.length;
        const clickB = now();
        if (tokenPointB !== null) await press(tokenPointB, defMod);
        await sleep(3500);
        const navB = judgeClickNavigation(handled, IDENTITY, clickB, []);
        const uiTextB = await evalPage(
          `[...document.body.children].map((c) => (c.shadowRoot ? c.shadowRoot.textContent : "")).join(" | ")`,
        ).catch(() => "");
        if (/not indexed/i.test(uiTextB)) await shoot("not-indexed-offer");
        assertion(
          "other-commit-snapshot-never-navigates",
          tokenPointB !== null && navB.exact.length === 0 && navB.wrong.length === 0,
          {
            navB,
            tokenPointB,
          },
        );
        step(
          "other-commit-snapshot-says-not-indexed",
          /not indexed/i.test(uiTextB) ? "PASS" : "NOT_VERIFIED",
          `worker API requests for that page: ${apiLog.length - apiBeforeB}; page text: ${JSON.stringify(uiTextB).slice(0, 160)}`,
        );
      }

      // Partial index (CIB-91, ADR-0007 A6 and A8): the commit whose index was stored flagged partial. A definition click must show the existing
      // unavailable message: never a hit and never "No definition found" (a miss in a partial index proves nothing), no offer to index, no
      // navigation, and no request beyond the worker's fixture API answers (no download, no egress).
      await cdp.send("Page.navigate", { url: pageP.url }, pageSession);
      const pReady = await waitFor(
        "the partial-index fixture document",
        async () => {
          try {
            return (
              (await evalPage(
                `location.href === ${JSON.stringify(pageP.url)} && document.readyState === "complete"`,
              )) === true
            );
          } catch {
            return false;
          }
        },
        30_000,
      ).catch(() => false);
      if (!pReady)
        assertion("partial-index-click-says-incomplete", false, { reason: "the partial fixture page did not load" });
      else {
        await mouse("mouseMoved", header.x, header.y, 1);
        await sleep(300);
        const rectP = await evalPage(
          `(() => { const r = document.querySelector('.react-code-lines #LC${INTENT_LINE}').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`,
        );
        const targetP = centreOf(rectP);
        await mouse("mouseMoved", targetP.x, targetP.y, 1);
        await sleep(3000); // the chunk loads and asks for the shard of THIS commit
        const tokenPointP = await evalPage(tokenPointExpression(INTENT_LINE, tokenCol, 3)).catch(() => null);
        const apiBeforeP = apiLog.length;
        const handledBeforeP = handled.length;
        if (TIER_A_ON) {
          // A member access is never served from a partial index: the partial-index message, never a label (ADR-0016 section 6).
          const memberPoint = await evalPage(
            tokenPointExpression(INTENT_LINE, locate(FIXTURE_FILE, INTENT_LINE, "inc"), 3),
          ).catch(() => null);
          if (memberPoint !== null) await press(memberPoint, defMod);
          await sleep(2500);
          const memberText = await evalPage(
            `[...document.body.children].map((c) => (c.shadowRoot ? c.shadowRoot.textContent : "")).join(" | ")`,
          ).catch(() => "");
          const memberJudged = judgePartialClickText(memberText);
          assertion("tier-a-member-access-says-partial-index-text", memberPoint !== null && memberJudged.ok, {
            reasons: memberJudged.reasons,
            pageText: memberText.slice(0, 200),
          });
        }
        const clickP = now();
        if (tokenPointP !== null) await press(tokenPointP, defMod);
        await sleep(3500);
        const navP = judgeClickNavigation(handled, IDENTITY, clickP, []);
        const uiTextP = await evalPage(
          `[...document.body.children].map((c) => (c.shadowRoot ? c.shadowRoot.textContent : "")).join(" | ")`,
        ).catch(() => "");
        const closedP = TIER_A_ON ? await domNotice() : { text: "", buttons: [] };
        const textP = TIER_A_ON
          ? judgeTierALabel(closedP.text, { path: TIER_A_CLICK.targetFile, line: TIER_A_CLICK.targetLine })
          : judgePartialClickText(uiTextP);
        const extraP = unexpectedPartialRequests(apiLog, apiBeforeP);
        const downloads = handled.slice(handledBeforeP).filter((h) => /codeload|tarball|zipball/i.test(h.url));
        // The unavailable text alone cannot tell `incomplete` from rate-limited, stale or a store error: ask the worker the exact request the
        // chunk sends, from the extension's isolated world on this page, and require the raw `incomplete` reply that echoes commit and path.
        const manifestNameP = report.provenance.manifest?.name;
        const isoP = contexts
          .filter(
            (c) =>
              c.auxData?.type === "isolated" &&
              c.auxData?.isDefault !== true &&
              (c.name === manifestNameP || String(c.origin ?? "").startsWith(`chrome-extension://${ctx.extensionId}`)),
          )
          .at(-1);
        let rawReplyP = null;
        if (isoP !== undefined) {
          rawReplyP = await cdp
            .send(
              "Runtime.evaluate",
              {
                expression: `(async () => JSON.stringify(await chrome.runtime.sendMessage({ kind: "shard", href: location.href, observed: ${JSON.stringify(PARTIAL_IDENTITY.sha)} })))()`,
                contextId: isoP.id,
                awaitPromise: true,
                returnByValue: true,
              },
              pageSession,
              20_000,
            )
            .then((r) => r.result?.value ?? null)
            .catch(() => null);
        }
        if (TIER_A_ON) {
          let bytesP = null;
          let shardP = null;
          try {
            const data = JSON.parse(rawReplyP ?? "null")?.data;
            bytesP = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
            shardP = decodeShard(bytesP);
          } catch {
            // judged below: an undecodable reply is a failure
          }
          const rawJudged = judgeTierARaw(
            rawReplyP ?? "null",
            { sha: PARTIAL_IDENTITY.sha, path: FIXTURE_FILE },
            bytesP?.length ?? -1,
            shardP,
          );
          assertion("tier-a-worker-reply-is-partial-without-external", rawJudged.ok, {
            reasons: rawJudged.reasons,
            isolatedWorldFound: isoP !== undefined,
          });
        } else
          assertion(
            "partial-index-worker-reply-is-incomplete",
            rawReplyP ===
              JSON.stringify({ ok: true, status: "incomplete", sha: PARTIAL_IDENTITY.sha, path: FIXTURE_FILE }),
            { rawReply: rawReplyP, isolatedWorldFound: isoP !== undefined },
          );
        assertion(
          TIER_A_ON
            ? "tier-a-click-shows-the-partial-label-and-navigates-nowhere"
            : "partial-index-click-says-incomplete",
          tokenPointP !== null &&
            navP.exact.length === 0 &&
            navP.wrong.length === 0 &&
            textP.ok &&
            extraP.length === 0 &&
            downloads.length === 0,
          {
            navP,
            tokenPointP,
            reasons: textP.reasons,
            unexpectedRequests: extraP,
            downloads,
            pageText: uiTextP.slice(0, 200),
          },
        );
        if (TIER_A_ON) {
          // Open: a real trusted click on the notice's button. The capability is minted at THIS click; the page loads the same-commit
          // permalink of the definition's file exactly once (the harness answers it with a 404 document: the page is gone afterwards).
          const openNode = (await domNotice()).buttons.find((b) => b.label === "Open");
          const openPoint =
            openNode === undefined
              ? null
              : await cdp
                  .send("DOM.getBoxModel", { nodeId: openNode.nodeId }, pageSession, 20_000)
                  .then((r) => {
                    const q = r.model.content;
                    return { x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2 };
                  })
                  .catch(() => null);
          const openAt = now();
          if (openPoint !== null) await press(openPoint, 0);
          await sleep(4000);
          // CIB-103: the tab URL after Open, fragment included (a request URL never carries it). Informational: the golden judge reads it.
          const tabUrl = await cdp
            .send("Page.getNavigationHistory", {}, pageSession, 20_000)
            .then((h) => h.entries[h.currentIndex]?.url ?? null)
            .catch(() => null);
          evidence.informational.openTrace = { url: tabUrl, pressed: openPoint !== null };
          await goldenShot("open-destination");
          const openUrl = `https://github.com/${PARTIAL_IDENTITY.owner}/${PARTIAL_IDENTITY.repo}/blob/${PARTIAL_IDENTITY.sha}/${TIER_A_CLICK.targetFile}`;
          const navO = judgeClickNavigation(handled, PARTIAL_IDENTITY, openAt, [openUrl]);
          assertion(
            "tier-a-open-lands-on-the-same-commit-permalink-exactly-once",
            openPoint !== null && navO.exact.length === 1 && navO.exact[0] === openUrl && navO.wrong.length === 0,
            { openPoint, navO, expected: `${openUrl}#L${TIER_A_CLICK.targetLine}` },
          );
        }
      }

      // CIB-99: the index flow on commits with NO stored snapshot. A REAL job runs (the worker downloads the harness's tarball and the real
      // analyzer indexes it: the partial fixture, so the job ends partial), then the very next gesture on the SAME document (a marker proves no
      // reload) must show the result, and the finished view must be dismissable. Flow 1: Dismiss on the idle offer, then the next click right
      // after the job. Flow 2: Escape on the idle offer, then Dismiss on the finished view, then the click.
      const cardsNow = async () => {
        try {
          const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true }, pageSession, 20_000);
          return cardsFromTree(root);
        } catch {
          return cardsFromTree(null);
        }
      };
      const pressCardButton = async (label) => {
        for (const c of await cardsNow()) {
          const b = c.buttons.find((x) => x.label === label && x.visible);
          if (b === undefined) continue;
          const r = await cdp.send("DOM.getBoxModel", { nodeId: b.nodeId }, pageSession, 20_000).catch(() => null);
          if (r === null) return false;
          const q = r.model.content;
          await press({ x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2 }, 0);
          return true;
        }
        return false;
      };
      const pressEscape = async () => {
        for (const type of ["rawKeyDown", "keyUp"])
          await cdp.send(
            "Input.dispatchKeyEvent",
            { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
            pageSession,
            20_000,
          );
      };
      const flowTrace = [];
      evidence.informational.indexFlowTrace = flowTrace;
      const trace = async (step) => {
        const cards = await cardsNow();
        flowTrace.push({
          step,
          t: now(),
          href: await evalPage("location.href").catch(() => null),
          cards: cards.map((c) => ({ text: c.text, shown: c.buttons.filter((b) => b.visible).map((b) => b.label) })),
        });
        return cards;
      };
      // Poll for a card button instead of a fixed pause: the worker may have been restarted after the budget wait.
      const waitButton = (label, ms = 20_000) =>
        waitFor(
          `the "${label}" button`,
          async () => (await cardsNow()).some((c) => c.buttons.some((b) => b.label === label && b.visible)),
          ms,
        ).catch(() => false);
      // CIB-103: sample the visible "Indexing N of M files" text while a job runs (distinct states, in order of first sight).
      const startProgressSampler = () =>
        createProgressSampler({
          readCards: cardsNow,
          sleep,
          onFirstState: () => goldenShot("index-progress"),
          // a running job card offers Cancel (a real, visible button): record it, then release the held tarball (no sleep, no tuned delay)
          onRunningCard: () => tarballHold.markRunningCard(),
        });
      const indexFlow = async (n, dismissIdleWith, dismissFinishedWith) => {
        const id = `index-flow-${n}`;
        const golden = n === 3; // flow 3 also samples progress and takes the key-state screenshots
        const ipage = indexPages[n - 1];
        // The worker's call budget (callBudget.ts: 12 calls per tab and 24 per worker in a 60 s window; a lookup of an unseen commit costs 4)
        // is already spent by the steps above: wait the window out so this flow measures the index UI, not the budget's refusal.
        await sleep(BUDGET_WINDOW_MS);
        await cdp.send("Page.navigate", { url: ipage.url }, pageSession);
        const ready = await waitFor(
          `the index-flow fixture document ${n}`,
          async () => {
            try {
              return (
                (await evalPage(
                  `location.href === ${JSON.stringify(ipage.url)} && document.readyState === "complete"`,
                )) === true
              );
            } catch {
              return false;
            }
          },
          30_000,
        ).catch(() => false);
        if (!ready)
          return assertion(`${id}-next-click-works-after-indexing`, false, { reason: "the page did not load" });
        await mouse("mouseMoved", header.x, header.y, 1);
        await sleep(300);
        const rect = await evalPage(
          `(() => { const r = document.querySelector('.react-code-lines #LC${INTENT_LINE}')?.getBoundingClientRect(); return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null; })()`,
        ).catch(() => null);
        if (rect === null)
          return assertion(`${id}-next-click-works-after-indexing`, false, { reason: "the code line is missing" });
        const centre = centreOf(rect);
        await mouse("mouseMoved", centre.x, centre.y, 1);
        await sleep(3000); // the chunk loads and asks for the shard of THIS commit
        await evalPage(`window.__cibIndexFlowMarker = ${n}`);
        const gesture = async () => {
          const pt = await evalPage(tokenPointExpression(INTENT_LINE, tokenCol, 3)).catch(() => null);
          if (pt !== null) await press(pt, defMod);
          return pt !== null;
        };
        // 1. unindexed: the offer, then the idle indexing view with Dismiss (and Escape) that removes it.
        const clicked = await gesture();
        await waitButton("Index this version");
        await trace("after-first-gesture");
        if (golden) await goldenShot("unindexed-offer");
        const offered = await pressCardButton("Index this version");
        await waitButton("Start indexing", 5_000);
        const idle = judgeIndexOffer(await trace("idle-view"));
        assertion(`${id}-idle-view-offers-start-and-dismiss`, clicked && offered && idle.ok, { reasons: idle.reasons });
        if (dismissIdleWith === "button") await pressCardButton("Dismiss");
        else await pressEscape();
        await sleep(600);
        const gone = judgeNoCards(await trace("after-idle-dismiss"));
        assertion(`${id}-idle-view-is-dismissed-by-${dismissIdleWith}`, gone.ok, { reasons: gone.reasons });
        // 2. offer again (the answer is still "not indexed"), start the job and wait until it ends.
        await gesture();
        await waitButton("Index this version");
        const offeredAgain = await pressCardButton("Index this version");
        await waitButton("Start indexing", 5_000);
        const sampler = golden ? startProgressSampler() : null;
        const again = offeredAgain && (await pressCardButton("Start indexing"));
        const ended = again
          ? await waitFor(
              `the index job ${n} to end`,
              async () => {
                const c = await cardsNow();
                return c.some((x) => /Partial index:|Indexing complete|failed|cancelled|unavailable/i.test(x.text))
                  ? c
                  : null;
              },
              90_000,
            ).catch(() => null)
          : null;
        if (sampler !== null) {
          const sampled = await sampler.stop();
          flowTrace.push({ step: "progress-samples", t: now(), texts: sampled.texts, cancelSeen: sampled.cancelSeen });
          evidence.informational.tarballHold = tarballHold.evidence;
        }
        await trace("job-ended");
        if (golden) await goldenShot("index-finished-partial");
        const done = judgeFinishedIndex(ended ?? []);
        assertion(`${id}-finished-view-offers-dismiss-only`, again && ended !== null && done.ok, {
          reasons: done.reasons,
          cards: (ended ?? []).map((c) => ({ text: c.text, buttons: c.buttons })),
        });
        if (dismissFinishedWith === "button") {
          await pressCardButton("Dismiss");
          await sleep(600);
          const g2 = judgeNoCards(await cardsNow());
          assertion(`${id}-finished-view-is-dismissed-by-button`, g2.ok, { reasons: g2.reasons });
          await trace("after-finished-dismiss");
        } else if (dismissFinishedWith === "escape") {
          await pressEscape();
          await sleep(600);
          const g3 = judgeNoCards(await cardsNow());
          assertion(`${id}-finished-view-is-dismissed-by-escape`, g3.ok, { reasons: g3.reasons });
          await trace("after-finished-dismiss");
        }
        // 3. the very next gesture on the same document shows the result (no reload).
        const apiBefore = apiLog.length;
        const handledBefore = handled.length;
        const clicked2 = await gesture();
        await waitFor(
          "a result card",
          async () => (await cardsNow()).some((c) => !/definitions are shown only where verified/.test(c.text)),
          15_000,
        ).catch(() => {});
        const result = judgeNextClickResult(await trace("next-click"), {
          on: TIER_A_ON,
          path: TIER_A_CLICK.targetFile,
          line: TIER_A_CLICK.targetLine,
        });
        if (golden) await goldenShot("definition-label");
        const marker = await evalPage("window.__cibIndexFlowMarker").catch(() => null);
        const documents = handled.slice(handledBefore).filter((h) => h.resourceType === "Document").length;
        assertion(
          `${id}-next-click-works-after-indexing`,
          clicked2 &&
            result.ok &&
            marker === n &&
            documents === 0 &&
            apiLog.slice(apiBefore).every((l) => l.answered && l.error === undefined),
          { reasons: result.reasons, marker, documentRequestsAfterClick: documents },
        );
      };
      await indexFlow(1, "button", "none");
      await indexFlow(2, "escape", "button");
      // CIB-103: flow 3 only in the Tier A switch-ON child run, the one the golden judge reads (keeps the shipped-build run as short as before).
      if (TIER_A_ON) await indexFlow(3, "button", "escape");
      // CIB-103: the Python user journey (observation only, no assertion; judged by golden/pyJourney.mjs). Then the budget window is waited
      // out again so the steps after it start with the budget they had before this journey existed.
      if (PY_JOURNEY_FIXTURE !== null) {
        const pyJourney = {};
        evidence.informational.pyJourney = pyJourney;
        for (const flow of PY_FLOWS)
          pyJourney[flow.key] = await runPyJourneyFlow(
            {
              cdp,
              pageSession,
              evalPage,
              waitFor,
              sleep,
              now,
              mouse,
              press,
              header,
              defMod,
              cardsNow,
              pressCardButton,
              pressEscape,
              goldenShot,
              handled,
              apiLog,
              holds: pyHolds,
              identity: IDENTITY,
              startUrls: PY_JOURNEY_FIXTURE.startUrls,
              budgetWindowMs: BUDGET_WINDOW_MS,
            },
            flow,
          );
        await sleep(BUDGET_WINDOW_MS);
      }

      // Row clicks (CIB-31): back on the fixture commit, through the closed panel with real input events. Last: the positive click navigates.
      await cdp.send("Page.navigate", { url: page.url }, pageSession);
      const aReady = await waitFor(
        "the fixture document again",
        async () => {
          try {
            return (
              (await evalPage(
                `location.href === ${JSON.stringify(page.url)} && document.readyState === "complete"`,
              )) === true
            );
          } catch {
            return false;
          }
        },
        30_000,
      ).catch(() => false);
      if (!aReady) assertion(ROW_ASSERTION, false, { reason: "the fixture page did not reload for the row click" });
      else {
        const openPanel = async () => {
          await mouse("mouseMoved", header.x, header.y, 1);
          await sleep(300);
          const rect = await evalPage(
            `(() => { const r = document.querySelector('.react-code-lines #LC${INTENT_LINE}').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`,
          );
          const centre = centreOf(rect);
          await mouse("mouseMoved", centre.x, centre.y, 1);
          await sleep(3000);
          const pt = await evalPage(tokenPointExpression(INTENT_LINE, tokenCol, 3)).catch(() => null);
          if (pt === null) return null;
          await press(pt, MOD.alt);
          return waitFor(
            "the usages panel with rows",
            async () => {
              const s = await uiState();
              return s?.usages === true && s.panelState !== "loading" && s.panelRows >= 1 ? s : null;
            },
            15_000,
          ).catch(() => null);
        };
        await runRowClick({
          cdp,
          pageSession,
          sleep,
          now,
          waitFor,
          assertion,
          step,
          evidence,
          evalPage,
          press,
          uiState,
          handled,
          identity: IDENTITY,
          currentPath: FIXTURE_FILE,
          openPanel,
        });
      }
    }

    // Late extras (extras-late/*.mjs): run after the negative controls, when the page may be any fixture document. They load pages themselves.
    evidence.informational.lateExtras = await runPhaseExtras(
      {
        cdp,
        sleep,
        now,
        assertion,
        step,
        evidence,
        evalPage,
        waitFor,
        pageSession,
        press,
        domPanel,
        uiState,
        shoot,
        shooter,
        defMod,
        line: INTENT_LINE,
        tokenCol,
        fixtureFile: FIXTURE_FILE,
        identity: IDENTITY,
        pageUrl: page.url,
        targetUrl: targetPage.url,
        handled,
        apiLog,
        extraPages,
        apiOverride,
        rootPageUrl: rootPage.url,
        blobBodyHtml: /<body>([\s\S]*)<\/body>/.exec(page.html)?.[1] ?? "",
        network,
        extensionId: ctx.extensionId,
      },
      new URL("./extras-late/", import.meta.url),
    );
    const manifestProblems = checkManifest(shooter.manifest());
    assertion("preview-manifest-complete-and-distinct", manifestProblems.length === 0, {
      problems: manifestProblems,
      dropped: shooter.dropped,
    });
    shooter.writeManifest();
    evidence.informational.previewScreenshots = { images: shooter.entries.length, failures: shooter.failures };

    // 6c. The shard request reaches the service worker: its GitHub API lookup for the FIXTURE repository is observed (it fails at the
    // resolver: nothing leaves the machine). Seen only after the chunk was delivered and a trusted click or intent primed the route.
    const swApi = network.filter(
      (n) =>
        n.phase === GITHUB_PHASE &&
        allowedCategory(n, {
          handledIds,
          lazyHost: state.lazyHost,
          extensionId: ctx.extensionId,
          apiExpect: { owner: IDENTITY.owner, repo: IDENTITY.repo, repoId: IDENTITY.repoId },
        }) === "extension-service-worker-fixture-api-request",
    );
    evidence.informational.serviceWorkerApiRequests = swApi.map((n) => ({ method: n.method, url: n.url }));
    step(
      "shard-request-reaches-service-worker",
      swApi.length > 0 ? "PASS" : "NOT_VERIFIED",
      swApi.length > 0
        ? `the worker looked up ${swApi[0].url} (blocked by the resolver rule, as designed)`
        : "no service-worker request for the fixture repository was observed: the chunk's message may not have reached the worker, or the worker answered without a lookup",
    );

    evidence.informational.workerApiLog = apiLog;
    assertion(
      "every-worker-api-request-was-an-expected-fixture-get",
      apiLog.length > 0 && apiLog.every((l) => l.answered && l.error === undefined),
      { total: apiLog.length, unexpected: apiLog.filter((l) => !l.answered || l.error !== undefined).slice(0, 5) },
    );

    // 7. CSP: every signal of the phase is recorded; a block of the lazy import fails.
    // The 60 s waits of the index flows let the worker idle-stop; its restart makes DevTools replay the worker's console and audit entries from
    // the controls of earlier phases (same target, same original timestamps). Only a signal with the identical origin identity (ghLib.replayIdentity:
    // target, channel, detail and original timestamp, or script location for audits) is set aside and listed; identical text alone never hides one.
    const { counted: phaseViolations, replayed: replayedSignals } = splitReplayedSignals(violations, GITHUB_PHASE);
    evidence.informational.replayedCspSignals = replayedSignals.map((v) => ({
      channel: v.channel,
      targetType: v.targetType,
      targetUrl: v.targetUrl,
      detail: v.detail,
    }));
    const phaseFailures = failures.filter((f) => f.phase === GITHUB_PHASE);
    evidence.informational.cspSignals = phaseViolations.map((v) => ({
      channel: v.channel,
      targetType: v.targetType,
      targetUrl: v.targetUrl,
      detail: v.detail,
    }));
    evidence.informational.consoleAndNetworkErrors = { failedRequests: phaseFailures };
    evidence.expectedPageCsp = EXPECTED_PAGE_CSP;
    const csp = judgeCsp(phaseViolations, phaseFailures);
    assertion("github-phase-no-unexpected-csp-signal", csp.ok, {
      cspSignalsInPhase: csp.totalSignals,
      unexpectedOnPage: csp.unexpectedPage.slice(0, 5),
      onExtensionTargets: csp.extension.slice(0, 5),
      namingLazy: csp.lazyNamed.slice(0, 3),
      cspBlockedRequests: csp.blockedRequests.slice(0, 3),
    });

    // 8. No real network: every github.com request in the log was answered by the harness.
    const handledNow = unhandledGithubRequests(network, handledIds);
    assertion(
      "every-github-request-was-answered-by-the-harness",
      handledNow.length === 0 && handled.every((h) => h.kind !== "fulfill-failed"),
      {
        handled: handled.map((h) => `${h.kind} ${h.url}`),
        unhandled: handledNow.slice(0, 5),
      },
    );

    for (const d of DEFERRED_STEPS) step(d.id, "NOT_VERIFIED", d.reason);
    evidence.handledRequests = handled;
    fs.writeFileSync(path.join(ctx.outDir, "github-fixture-evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
    console.log(
      `github-fixture: dormancy=${dormancy.status} delivery counts=${JSON.stringify(delivery.counts)} lazyHost!=extId=${evidence.informational.isolatedWorld.dynamicUrlHostDiffersFromExtensionId} cspSignals=${phaseViolations.length}`,
    );
  } finally {
    cdp.onEvent = prev;
    await cdp.send("Fetch.disable", {}, pageSession).catch(() => {});
    if (swSession !== null) await cdp.send("Fetch.disable", {}, swSession).catch(() => {});
    await cdp.send("Target.closeTarget", { targetId: pageTargetId }).catch(() => {});
  }
  return allowance;
}
