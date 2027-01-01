// Click-path notice (CIB-27, ux-spec 3): one short line of text that says why a Go to Definition click did nothing. Text only
// (textContent, never markup). A fixed card on the shared message slot (surface.ts), so it shifts no layout, takes no focus, changes no
// selection, and has no timer and no observer: it stays until the next notice, the next click, a route change or a dismissal by the
// user's own trusted click on its button. An `unindexed` notice (an offer, the worst rank) also shows its offer button; a trusted click
// runs the offer (the controller re-checks user activation) and the notice goes away. The notice itself never indexes anything. A `partial`
// notice (a Tier A hit from a partial index) and a `cloud` notice (an answer computed by the signed-in Cloud) with a `follow` action shows Open: a trusted click passes ITS event to the controller, which mints
// at that moment.

import type { Handle, Notice } from "./definitionController";
import { type Action, INERT, mountChip, present } from "./surface";

export const NOTICE_DISMISS = "Dismiss";

export function showNotice(parent: Element, notice: Notice): Handle {
  const actions: Action[] = [];
  if (notice.kind === "unindexed") {
    const offer = notice.offer;
    actions.push({
      label: offer.label,
      run(end) {
        try {
          offer.run();
        } catch {
          // a failing offer is the host's concern; the notice still goes away
        } finally {
          end();
        }
      },
    });
  }
  if ((notice.kind === "partial" || notice.kind === "cloud") && notice.follow !== undefined) {
    const follow = notice.follow;
    actions.push({
      label: "Open",
      run(end, event) {
        try {
          follow(event);
        } finally {
          end();
        }
      },
    });
  }
  actions.push({ label: NOTICE_DISMISS, run: (end) => end() });
  return (
    present(notice.kind === "unindexed" ? 3 : 2, () =>
      mountChip(parent, notice.text, actions, undefined, notice.kind === "partial" || notice.kind === "cloud"),
    )?.h ?? INERT
  );
}
