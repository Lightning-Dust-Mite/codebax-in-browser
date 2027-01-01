// Wiring of the lazy chunk in a real page (CIB-27). Layout-dependent (caretPositionFromPoint): NOT verifiable under happy-dom.
// Loading this chunk IS the user's intent (the bootstrap loads it on the first modifier key / pointer over the code lines), so the
// one shard request for the current route is started here. A soft navigation drops the shard at once and arms a fresh intent
// trigger for the new route; clicks are answered from the in-memory shard and send nothing.
//
// Find Usages (Alt-click) is composed in usagesWiring.ts and advancedController.ts, in this same chunk (no second file, no global handle).
//
// Go to Definition (Cmd-click on macOS, Ctrl-click elsewhere) is composed here from parts that each own one check:
//   click in the code lines (this file) -> trusted-gesture and no-default check (definitionController.ts) -> token lookup (chunk.ts)
//   -> reply identity vs. the page NOW (definitionController.ts, navigate.ts) -> mint a one-use capability -> commit -> sink.ts.
// A cross-file jump is one hard load of a permalink at the verified full commit SHA (sink.ts); a same-file jump is a scroll. Nothing
// reloads the page except the stale chip's Refresh button (refresh.ts), on a trusted click with user activation. No timers, no polling,
// no retries, no repository code is run. This file owns the chunk's one extension call: a single one-shot message to the service worker.

import { isCodeRegionTarget } from "../githubDom";
import { createIntentTrigger, type IntentTrigger } from "../intent";
import { parseGithubUrl } from "../route";
import { watchRoute } from "../routeWatch";
import { type Chunk, createChunk } from "./chunk";
import { requestCloudDef } from "./cloudDefClient";
import { createDefinitionController, type DefinitionController } from "./definitionController";
import type { CaretResolver } from "./domHit";
import { createShardClient } from "./lookup";
import { commit, mint, type RouteView } from "./navigate";
import { showNotice } from "./notice";
import { readPageHint } from "./pageHint";
import { reloadPage } from "./refresh";
import { scrollToLine } from "./scroll";
import { assignSink } from "./sink";
import { createStaleChip } from "./staleChip";
import { type RuntimePort, requestShard } from "./transport";
import { inLink, type UsagesWiring, wireUsages } from "./usagesWiring";

/** Replaced by the bundler (wxt.config.ts `define`) in every bundle: null when the build has no Cloud API origin. Not defined in unit tests. */
declare const __CODEBAX_CLOUD_HOST_PATTERN__: string | null | undefined;

const browserResolver: CaretResolver = {
  caretAt(x, y) {
    const pos = document.caretPositionFromPoint(x, y);
    return pos === null ? null : { node: pos.offsetNode, offset: pos.offset };
  },
};

/** The only message the chunk ever sends. transport.ts builds it (one validated `{kind: "shard", href, observed?}` per route). */
const runtimePort: RuntimePort = {
  sendMessage: (m) => chrome.runtime.sendMessage(m),
};

/** The route of the page NOW, in the shape the navigation guard compares (never cached). */
function readRoute(): RouteView | null {
  const route = parseGithubUrl(location.href);
  if (route === null) return null;
  const view = { owner: route.owner, repo: route.repo, key: route.refAndPath };
  return route.sha === undefined ? view : { ...view, sha: route.sha };
}

const userActive = (): boolean => navigator.userActivation?.isActive === true;

/** The stale chip's Refresh: needs the chip's trusted click (staleChip.ts) and, here, a live user activation: a script cannot reload the page. */
function refreshPage(): void {
  if (userActive()) reloadPage();
}

function newController(chunk: Chunk, usages: UsagesWiring): DefinitionController {
  return createDefinitionController({
    lookupAt: (x, y) => chunk.lookupAt(x, y),
    readHint: () => readPageHint(document, location.href),
    readRoute,
    isMac: /^Mac/i.test(navigator.platform),
    mint,
    commit,
    navigate: assignSink,
    scrollToLine: (line) => {
      scrollToLine(document, line);
    },
    refresh: refreshPage,
    showStale: (onRefresh) => createStaleChip({ parent: document.body, onRefresh }),
    notify: (notice) => showNotice(document.body, notice),
    // A same-file jump leaves a position on the stack the Back chip pops (usagesWiring.ts).
    session: { pushJump: (position) => usages.pushJump(position) },
    // The notice's "Index this version" button (trusted click, live activation: definitionController.ts) mounts the indexing view.
    onAdvanced: () => usages.offerIndex(),
    isActive: userActive,
  });
}

/** Marks this world's document once the chunk booted, so a second evaluation of the file installs nothing more. */
export const BOOTED = Symbol.for("cib.lazy.booted");

export function bootChunk(): Chunk {
  const again = (document as unknown as Record<symbol, Chunk | undefined>)[BOOTED];
  if (again !== undefined) return again; // already booted in this world: no second listener, trigger or request
  const client = createShardClient(
    (href, hint) => requestShard(runtimePort, href, hint),
    (href) => readPageHint(document, href),
    // The build constant is the first operand on purpose (as in background.ts): a build without a Cloud origin folds the whole source away.
    typeof __CODEBAX_CLOUD_HOST_PATTERN__ !== "undefined" && __CODEBAX_CLOUD_HOST_PATTERN__ !== null
      ? (href, hint, line, start) => requestCloudDef(runtimePort, href, hint, line, start)
      : undefined,
  );
  const chunk = createChunk({ root: document, resolver: browserResolver, client, getHref: () => location.href });
  (document as unknown as Record<symbol, Chunk>)[BOOTED] = chunk;
  // Find Usages (Alt-click): the core handle and the advanced controller, built as closures. The controller mounts nothing and arms no
  // timer until the first trusted Alt-click in the code lines.
  const usages = wireUsages({
    send: (m) => runtimePort.sendMessage(m),
    chunk,
    readHint: () => readPageHint(document, location.href),
    readRoute,
    userActive,
    refresh: refreshPage,
    getHref: () => location.href,
    // A finished index replaces the held "not indexed" answer: the very next gesture asks again, so it is answered without a reload.
    onIndexed: client.drop,
    coarse: () =>
      (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) || navigator.maxTouchPoints > 0,
  });
  let controller: DefinitionController | null = null;
  let trigger: IntentTrigger | null = null;
  let first = true;
  // Capture phase, but only for a click inside the code lines and not on a link: the controller prevents the default of a trusted definition gesture, so a
  // Cmd/Ctrl-click anywhere else on the page (links, the file tree) must never reach it.
  document.addEventListener(
    "click",
    (event) => {
      if (controller === null || !isCodeRegionTarget(event.target) || inLink(event.target)) return;
      void controller.onClick(event);
    },
    true,
  );
  const nav = (window as unknown as { navigation?: Parameters<typeof watchRoute>[0] }).navigation;
  watchRoute(
    nav,
    () => location.href,
    (route) => {
      trigger?.setRoute(null);
      trigger = null;
      controller?.destroy(); // a route change drops a pending lookup, the chip and any notice
      usages.onRoute(route === null ? "" : route.refAndPath); // closes the panel and job, clears the jump stack and the Back chip
      controller = route === null ? null : newController(chunk, usages);
      if (first) {
        first = false;
        if (route !== null) client.prime(location.href);
        return;
      }
      client.drop();
      if (route === null) return;
      trigger = createIntentTrigger({
        target: document,
        isCodeRegion: isCodeRegionTarget,
        loadChunk: () => {
          client.prime(location.href);
          return Promise.resolve();
        },
      });
      trigger.setRoute(route);
    },
  );
  return chunk;
}
