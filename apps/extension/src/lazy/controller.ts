// DRAFT / MEASUREMENT ONLY (CIB-25 P9). Throwaway composition that makes the bundler include every merged-but-unwired lazy module,
// so CI prints the real lazy.js size. Never merged. All effects go through injected stubs; nothing here reaches the page or the worker.

import { parseGithubUrl } from "../route";
import { classifyGesture } from "./gesture";
import { createIndexClient, type IndexPort } from "./indexClient";
import { mountIndexProgress } from "./indexProgressView";
import { commit, mint, type RouteView } from "./navigate";
import { mountPanel } from "./panelHost";
import { readPageHint } from "./pageHint";
import type { ChunkPort } from "./port";
import { createSession } from "./session";
import { createStaleChip } from "./staleChip";
import { requestUsages } from "./usagesClient";
import type { UsagesResult } from "./usagesView";

export type ControllerDeps = {
  doc: Document;
  getHref: () => string;
  port: ChunkPort & IndexPort;
  isMac: boolean;
  /** Injected no-op sinks. */
  sink: (url: string) => void;
  refresh: () => void;
};

export function composeAll(deps: ControllerDeps): () => void {
  const { doc, getHref, port, sink, refresh } = deps;
  const body = doc.body;
  const readRoute = (): RouteView | null => {
    const r = parseGithubUrl(getHref());
    return r === null ? null : { owner: r.owner, repo: r.repo, key: r.refAndPath, ...(r.sha ? { sha: r.sha } : {}) };
  };
  const readHint = () => readPageHint(doc, getHref());
  const index = createIndexClient({ port });
  const progress = mountIndexProgress(body, {
    fixture: true,
    onStart: () => void index.start({ href: getHref(), observed: readHint()?.sha ?? "" }),
    onCancel: () => void index.cancel(),
  });
  const chip = createStaleChip({ parent: body, onRefresh: refresh });
  const panel = mountPanel(body, {
    onJump: (row) => session.pushJump({ line: row.line, start: row.start }),
    onClose: () => session.destroy(),
    onMore: (page) => void session.lookupUsages({ path: "", line: 1, start: 0 }, page),
  });
  const session = createSession({
    route: getHref(),
    panel: {
      render: (r) => panel.render(r as unknown as UsagesResult),
      close: () => panel.destroy(),
      focusRegion: () => panel.focus(),
    },
    client: {
      readHint,
      usages: (a) =>
        requestUsages(
          port,
          { href: getHref(), hint: a.hint, target: a.target, page: a.page, route: getHref() },
          getHref,
        ),
    },
  });
  const onClick = (e: MouseEvent): void => {
    const gesture = classifyGesture(e, deps.isMac);
    const hint = readHint();
    if (gesture === null || hint === null) return;
    const nav = mint(
      { event: e, binding: hint, target: { path: hint.path, line: 1 } },
      { readHint, readRoute, isMac: deps.isMac },
    );
    if (nav !== null && nav.kind === "verified-nav") commit(nav, { readHint, readRoute, sink });
    progress.render({ status: "idle", fixture: true });
  };
  doc.addEventListener("click", onClick);
  return () => {
    doc.removeEventListener("click", onClick);
    chip.destroy();
    progress.destroy();
    panel.destroy();
    session.destroy();
    index.destroy();
  };
}
