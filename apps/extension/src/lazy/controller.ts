// DRAFT / MEASUREMENT ONLY (CIB-25 P9), variant V2: usagesClient only (no UI, no session, no navigate, no index).
import type { ChunkPort } from "./port";
import { requestUsages } from "./usagesClient";
import { readPageHint } from "./pageHint";

export type ControllerDeps = { doc: Document; getHref: () => string; port: ChunkPort; isMac: boolean; sink: (url: string) => void; refresh: () => void };

export function composeAll(deps: ControllerDeps): () => void {
  const { doc, getHref, port } = deps;
  const onClick = (): void => {
    const hint = readPageHint(doc, getHref());
    if (hint !== null) void requestUsages(port, { href: getHref(), hint, target: { path: hint.path, line: 1, start: 0 }, page: 0, route: getHref() }, getHref);
  };
  doc.addEventListener("click", onClick);
  return () => doc.removeEventListener("click", onClick);
}
