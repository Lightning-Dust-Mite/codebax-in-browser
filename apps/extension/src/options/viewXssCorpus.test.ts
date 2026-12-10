// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { captureShadowRoots, rootOf } from "../../tests/support/shadowCapture";
import { mountIndexView } from "../lazy/indexProgressView";
import type { SnapshotKey } from "../snapshot";
import type { StoreEntry } from "../store/shardStore";
import { type OptionsStore, renderOptions } from "./view";

// CIB-32 XSS corpus for the two surfaces that showed repository- or analyzer-derived strings with a single payload test only: the
// options page (a stored snapshot's key fields) and the indexing view (its label, phase and status). Every payload must stay text:
// no element beyond the page's own, no handler or URL attribute, nothing evaluated. Oversized strings must not throw or add elements.
captureShadowRoots();

const PAYLOADS: readonly [string, string][] = [
  ["script", "<script>globalThis.pwned=1</script>"],
  ["img onerror", '<img src=x onerror="globalThis.pwned=1">'],
  ["svg onload", "<svg/onload=globalThis.pwned=1>"],
  ["javascript url", "javascript:globalThis.pwned=1"],
  ["data url", "data:text/html,<script>globalThis.pwned=1</script>"],
  ["double-quote attribute breakout", '" onmouseover="globalThis.pwned=1" x="'],
  ["single-quote attribute breakout", "' autofocus onfocus='globalThis.pwned=1"],
  ["tag-closing breakout", "</li></ul></main><iframe srcdoc='<script>globalThis.pwned=1</script>'></iframe>"],
  ["template literal", ["$", "{globalThis.pwned=1}`", "$", "{globalThis.pwned=1}`"].join("")],
  ["angular and mustache", "{{constructor.constructor('globalThis.pwned=1')()}}"],
  ["html entity", "&lt;img src=x onerror=globalThis.pwned=1&gt;&#60;b&#62;"],
  ["right-to-left override and isolates", "src/‮a.ts‬⁦x⁩"],
  ["zero-width and BOM", "a​b‌c‍d﻿e"],
  ["control characters", "a\u0000b\u0007c\u001bd\u0085e"],
  ["unpaired surrogate", "a\ud800b"],
  ["fullwidth lookalike brackets", "＜script＞globalThis.pwned=1＜/script＞"],
  ["oversized markup", `<b>${"x".repeat(300_000)}</b>`],
  ["oversized path-like", `${"dir/".repeat(60_000)}<img src=x onerror=1>.ts`],
];

const BAD_ATTR = /^(on|href$|src$|srcdoc$|formaction$|action$|style$)/i;

afterEach(() => {
  document.body.replaceChildren();
  (globalThis as { pwned?: unknown }).pwned = undefined;
});

function entryWith(over: Partial<SnapshotKey>): StoreEntry {
  const key: SnapshotKey = {
    host: "github.com",
    repoId: 1,
    sha: "a".repeat(40),
    configFingerprint: "cfg",
    analyzer: { id: "ts", version: "1" },
    schemaVersion: 1,
    ...over,
  };
  return {
    id: "id",
    key,
    repoId: key.repoId,
    bytes: 1024,
    shardCount: 1,
    createdAt: 1,
    lastUsed: 1,
    completeness: "complete",
  };
}

async function renderEntry(e: StoreEntry): Promise<HTMLElement> {
  const store: OptionsStore = {
    list: async () => [e],
    deleteRepository: async () => 0,
    deleteAll: async () => undefined,
    close: () => undefined,
  };
  document.body.replaceChildren();
  const root = document.createElement("main");
  document.body.append(root);
  await renderOptions(root, { openStore: async () => store, budgetBytes: 1 << 20 }).idle();
  return root;
}

describe.each(PAYLOADS)("options page, hostile stored string: %s", (_n, payload) => {
  it.each([
    ["sha", { sha: payload }],
    ["host", { host: payload }],
    ["config fingerprint", { configFingerprint: payload }],
    ["analyzer id and version", { analyzer: { id: payload, version: payload } }],
  ] as [string, Partial<SnapshotKey>][])("%s is text only", async (_f, over) => {
    // The page's own structure is the baseline: a benign entry renders exactly the same element sequence.
    const baseline = await renderEntry(entryWith({}));
    const tags = (r: HTMLElement): string[] => [...r.querySelectorAll("*")].map((el) => el.tagName);
    const baselineTags = tags(baseline);
    const root2 = await renderEntry(entryWith(over));
    expect(tags(root2)).toEqual(baselineTags);
    for (const el of root2.querySelectorAll("*"))
      for (const a of el.getAttributeNames()) expect(a).not.toMatch(BAD_ATTR);
    expect(root2.querySelectorAll("img, script, svg, iframe, a, form, object, embed, link")).toHaveLength(0);
    expect(root2.querySelectorAll("li")).toHaveLength(1);
    expect((globalThis as { pwned?: unknown }).pwned).toBeUndefined();
  });
});

// The only caller-supplied string the indexing view puts in the DOM is `label` (an aria-label attribute value); `phase` and `status` only
// select fixed strings (describe()). So: the label must stay an attribute and add no element, and phase/status text must be the fixed text.
describe.each(PAYLOADS)("indexing view, hostile label and state strings: %s", (_n, payload) => {
  it("the label stays an attribute value, and hostile phase and status select only fixed text", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = mountIndexView(parent, {
      onStart: () => undefined,
      onCancel: () => undefined,
      onDismiss: () => undefined,
      label: payload,
    });
    for (const state of [
      { status: "running", phase: payload, done: 1 },
      { status: payload },
      { status: "failed", phase: payload },
    ])
      view.render(state as never);
    const root = rootOf(parent.firstElementChild) as ShadowRoot;
    for (const el of root.querySelectorAll("*")) {
      expect(["STYLE", "DIV", "P", "BUTTON"]).toContain(el.tagName);
      for (const a of el.getAttributeNames()) expect(a).not.toMatch(BAD_ATTR);
    }
    expect(root.querySelectorAll("img, script, svg, iframe, a, form, object, embed, link")).toHaveLength(0);
    expect(root.querySelector("[role=region]")?.getAttribute("aria-label")).toBe(payload);
    expect(root.querySelector("[role=region] > p")?.textContent).toBe("Indexing failed."); // last state: phase is ignored
    expect((root.textContent ?? "").includes(payload.slice(0, 8))).toBe(false);
    expect((globalThis as { pwned?: unknown }).pwned).toBeUndefined();
    view.destroy();
  });
});
