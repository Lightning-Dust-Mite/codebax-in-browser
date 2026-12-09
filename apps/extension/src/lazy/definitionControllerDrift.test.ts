// @vitest-environment happy-dom
// CIB-44 acceptance 2: on an unknown GitHub DOM the real hit test refuses and the controller then SAYS so (visible state), never navigates.
// Composes the saved drift fixtures with the real hitTestCaret and the real controller (fake sinks, no browser, no GitHub).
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
    const { w, controller } = setup(() =>
      Promise.resolve({ kind: "unsupported-dom" as const, reason: "no-code-view" as const }),
    );
    expect(await controller.onClick(new FakeClick())).toBe("unreadable");
    expect(w.notices).toEqual([{ kind: "unavailable", text: UNREADABLE_TEXT }]);
    expect(w.navigated).toEqual([]);
    expect(w.scrolled).toEqual([]);
  });
});
