import assert from "node:assert/strict";
import { test } from "node:test";
import { closedPanelFromTree } from "./ghLib.mjs";

const node = (nodeName, attributes = [], extra = {}) => ({
  nodeId: Math.floor(Math.random() * 1e6),
  nodeName,
  attributes,
  ...extra,
});

test("closedPanelFromTree: finds the region and its row buttons inside a closed shadow root", () => {
  const b1 = node("BUTTON");
  const b2 = node("BUTTON");
  const region = node("DIV", ["role", "region", "aria-label", "Code navigation: usages", "data-state", "results"], {
    children: [b1, b2],
  });
  const host = node("DIV", [], {
    shadowRoots: [node("#document-fragment", [], { children: [node("STYLE"), region] })],
  });
  const root = node("#document", [], {
    children: [node("HTML", [], { children: [node("BODY", [], { children: [host] })] })],
  });
  const out = closedPanelFromTree(root);
  assert.equal(out.usages, true);
  assert.equal(out.state, "results");
  assert.deepEqual(out.rowIds, [b1.nodeId, b2.nodeId]);
});

test("closedPanelFromTree: buttons outside the region are not rows, and no region is not present", () => {
  const lone = node("BUTTON");
  const root = node("#document", [], { children: [lone] });
  assert.deepEqual(closedPanelFromTree(root), { usages: false, state: null, rowIds: [], regionId: null });
  assert.equal(closedPanelFromTree(null).usages, false);
  assert.equal(closedPanelFromTree(undefined).usages, false);
});
