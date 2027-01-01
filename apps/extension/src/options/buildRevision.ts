// Options-page build line (CIB-45, TRIAL-01): one static line, "Build <12-hex revision>", so a tester can see which commit an evaluation build
// was made from. The revision is a build-time constant (wxt.config.ts `define`, parsed by src/gates/buildRevision.ts); this module performs no
// I/O, names no extension global and renders with textContent only. entrypoints/options/main.ts mounts it only when the build has a revision,
// so the default build contains neither this code nor the line.

export const BUILD_REVISION_ID = "build-revision";

export function buildRevisionLine(doc: Document, revision: string): HTMLElement {
  const p = doc.createElement("p");
  p.id = BUILD_REVISION_ID;
  p.textContent = `Build ${revision}`;
  return p;
}
