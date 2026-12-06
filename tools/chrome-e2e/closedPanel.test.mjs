import assert from "node:assert/strict";
import { test } from "node:test";
import { closedPanelFromTree } from "./ghLib.mjs";

let id = 1;
const node = (nodeName, attributes = [], extra = {}) => ({ nodeId: id++, nodeName, attributes, ...extra });
const LABEL = ["aria-label", "Code navigation: usages"];
const region = (kids = [], state = "results") =>
  node("DIV", ["role", "region", ...LABEL, ...(state === null ? [] : ["data-state", state])], { children: kids });
const shadow = (kids, type = "closed") => node("#document-fragment", [], { shadowRootType: type, children: kids });
const docOf = (bodyKids) =>
  node("#document", [], { children: [node("HTML", [], { children: [node("BODY", [], { children: bodyKids })] })] });
const NONE = { usages: false, state: null, rowIds: [], regionId: null };

test("closedPanelFromTree: finds the mounted region and its rows in a closed root under a BODY child host", () => {
  const b1 = node("BUTTON");
  const b2 = node("BUTTON");
  const host = node("DIV", [], { shadowRoots: [shadow([node("STYLE"), region([b1, b2])])] });
  const out = closedPanelFromTree(docOf([host]));
  assert.equal(out.usages, true);
  assert.equal(out.state, "results");
  assert.deepEqual(out.rowIds, [b1.nodeId, b2.nodeId]);
});

test("decoy: a light-DOM element a page made with the same label does not count", () => {
  assert.deepEqual(closedPanelFromTree(docOf([region([node("BUTTON")])])), NONE);
});

test("decoy: the right label on the wrong tag does not count", () => {
  const span = node("SPAN", ["data-state", "results", ...LABEL]);
  assert.deepEqual(closedPanelFromTree(docOf([node("DIV", [], { shadowRoots: [shadow([span])] })])), NONE);
});

test("decoy: a region without a mounted view (no data-state) does not count", () => {
  assert.deepEqual(closedPanelFromTree(docOf([node("DIV", [], { shadowRoots: [shadow([region([], null)])] })])), NONE);
});

test("decoy: an OPEN shadow root does not count (the panel's is closed)", () => {
  assert.deepEqual(closedPanelFromTree(docOf([node("DIV", [], { shadowRoots: [shadow([region()], "open")] })])), NONE);
});

test("decoy: a panel nested under the page's own shadow root, or on a host that is not a BODY child, does not count", () => {
  const inner = node("DIV", [], { shadowRoots: [shadow([region()])] });
  const pageHost = node("DIV", [], { shadowRoots: [shadow([inner], "open")] });
  assert.deepEqual(closedPanelFromTree(docOf([pageHost])), NONE);
  const wrapper = node("DIV", [], { children: [inner] });
  assert.deepEqual(closedPanelFromTree(docOf([wrapper])), NONE);
});

test("decoy: buttons outside the region are not rows; no tree is not present", () => {
  const outside = node("BUTTON");
  const host = node("DIV", [], { shadowRoots: [shadow([outside, region([])])] });
  assert.deepEqual(closedPanelFromTree(docOf([host])).rowIds, []);
  assert.deepEqual(closedPanelFromTree(null), NONE);
  assert.deepEqual(closedPanelFromTree(undefined), NONE);
});
