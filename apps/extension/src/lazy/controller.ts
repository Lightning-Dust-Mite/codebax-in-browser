// DRAFT / MEASUREMENT ONLY (CIB-25 P9), variant V1: usagesClient + session + navigate + indexClient (no DOM views).
import { parseGithubUrl } from "../route";
import { classifyGesture } from "./gesture";
import { createIndexClient, type IndexPort } from "./indexClient";
import { commit, mint, type RouteView } from "./navigate";
import { readPageHint } from "./pageHint";
import type { ChunkPort } from "./port";
import { createSession } from "./session";
import { requestUsages } from "./usagesClient";

export type ControllerDeps = {
  doc: Document;
  getHref: () => string;
  port: ChunkPort & IndexPort;
  isMac: boolean;
  sink: (url: string) => void;
  refresh: () => void;
};

export function composeAll(deps: ControllerDeps): () => void {
  const { doc, getHref, port, sink } = deps;
  const readRoute = (): RouteView | null => {
    const r = parseGithubUrl(getHref());
    return r === null ? null : { owner: r.owner, repo: r.repo, key: r.refAndPath, ...(r.sha ? { sha: r.sha } : {}) };
  };
  const readHint = () => readPageHint(doc, getHref());
  const index = createIndexClient({ port });
  const session = createSession({
    route: getHref(),
    panel: { render: () => {}, close: () => {}, focusRegion: () => {} },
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
    void session.lookupUsages({ path: hint.path, line: 1, start: 0 });
    void index.start({ href: getHref(), observed: hint.sha });
  };
  doc.addEventListener("click", onClick);
  return () => {
    doc.removeEventListener("click", onClick);
    session.destroy();
    index.destroy();
  };
}
