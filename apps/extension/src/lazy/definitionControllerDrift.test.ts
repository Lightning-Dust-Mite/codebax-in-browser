// @vitest-environment happy-dom
// CIB-44 acceptance 2: on an unknown GitHub DOM the real hit test refuses and the controller then SAYS so (visible state), never navigates.
// Feeds the REAL hitTestCaret result for each fixture into the real controller (fake sinks, faked preventDefault via FakeClick, not the
// content-script wiring; no browser, no GitHub). Fixture provenance (tests/fixtures/github/README.md): blob-live-ssr.html is a genuine
// capture from github.com; drift-renamed-classes.html and drift-missing-cursor-area.html are hand-written approximations, not captures.
import { describe, expect, it } from "vitest";
import { FakeClick, setup } from "../../tests/definition-controller-fixture";
import { loadFixture, textNodeWith } from "../../tests/github-fixtures";
import { UNREADABLE_TEXT } from "./definitionController";
import { hitTestCaret } from "./domHit";

describe("unknown GitHub DOM: refusal is visible and inert", () => {
  it.each([
    ["renamed region classes", "drift-renamed-classes.html"],
    ["missing cursor textarea", "drift-missing-cursor-area.html"],
    ["server-rendered page without the cursor textarea", "blob-live-ssr.html"],
  ] as const)("%s: the click says the line is unreadable and navigates nowhere", async (_n, file) => {
    const d = loadFixture(file);
    const word = file === "blob-live-ssr.html" ? "supportsRequestStreams" : "total";
    const hit = hitTestCaret(d, { node: textNodeWith(d.body, word), offset: 2 });
    expect(hit).toEqual({ kind: "unsupported-dom", reason: "no-code-view" });
    if (hit.kind !== "unsupported-dom") throw new Error("expected the hit test to refuse");
    // the controller is fed the ACTUAL hit result: a change in the hit-test classification changes this outcome
    const { w, controller } = setup(() => Promise.resolve(hit));
    expect(await controller.onClick(new FakeClick())).toBe("unreadable");
    expect(w.notices).toEqual([{ kind: "unavailable", text: UNREADABLE_TEXT }]);
    expect(w.navigated).toEqual([]);
    expect(w.scrolled).toEqual([]);
  });
});
