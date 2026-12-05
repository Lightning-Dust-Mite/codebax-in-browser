// Wiring of the lazy chunk in a real page (CIB-27). Layout-dependent (caretPositionFromPoint): NOT verifiable under happy-dom.
// Loading this chunk IS the user's intent (the bootstrap loads it on the first modifier key / pointer over the code lines), so the
// one shard request for the current route is started here. A soft navigation drops the shard at once and arms a fresh intent
// trigger for the new route; clicks are answered from the in-memory shard and send nothing.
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

function newController(chunk: Chunk): DefinitionController {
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
    // Refresh needs the chip's trusted click (staleChip.ts) and, here, a live user activation: a script cannot reload the page.
    refresh: () => {
      if (userActive()) reloadPage();
    },
    showStale: (onRefresh) => createStaleChip({ parent: document.body, onRefresh }),
    notify: (notice) => showNotice(document.body, notice),
    // The jump stack and the index offer belong to the usages slice: nothing is kept or offered here.
    session: { pushJump: () => undefined },
    onAdvanced: () => undefined,
    isActive: userActive,
  });
}

/** Marks this world's document once the chunk booted, so a second evaluation of the file installs nothing more. */
export const BOOTED = Symbol.for("cib.lazy.booted");

/** True when the click landed on or inside a link: a Ctrl/Cmd-click there is the page's own (open in a new tab) and is never ours. */
function inLink(target: unknown): boolean {
  const closest = (target as { closest?: unknown } | null)?.closest;
  return typeof closest === "function" && (closest as (s: string) => unknown).call(target, "a") !== null;
}

export function bootChunk(): Chunk {
  const again = (document as unknown as Record<symbol, Chunk | undefined>)[BOOTED];
  if (again !== undefined) return again; // already booted in this world: no second listener, trigger or request
  const client = createShardClient(
    (href, hint) => requestShard(runtimePort, href, hint),
    (href) => readPageHint(document, href),
  );
  const chunk = createChunk({ root: document, resolver: browserResolver, client, getHref: () => location.href });
  (document as unknown as Record<symbol, Chunk>)[BOOTED] = chunk;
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
      controller = route === null ? null : newController(chunk);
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
