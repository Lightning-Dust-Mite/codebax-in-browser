import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeGeometry } from "./panelGeometry.mjs";

const desktop = { width: 1280, height: 800 };
const rect = (o) => ({ top: 500, left: 800, right: 1264, bottom: 784, width: 464, height: 284, ...o });

test("judgeGeometry: a fixed host inside the bottom of the viewport passes", () => {
  assert.deepEqual(judgeGeometry({ rect: rect({}), position: "fixed", viewport: desktop }), []);
});

test("judgeGeometry: the live defect (a static host at the end of the document, below the fold) is refused", () => {
  const p = judgeGeometry({
    rect: rect({ top: 1102, bottom: 1300 }),
    position: "static",
    viewport: { width: 1280, height: 778 },
  });
  assert.ok(p.some((x) => x.includes("not fixed")));
  assert.ok(p.some((x) => x.includes("below the fold")));
});

test("judgeGeometry: no element, no size, off the right edge and a host floating mid-screen are each refused", () => {
  assert.deepEqual(judgeGeometry({ rect: null, position: "fixed", viewport: desktop }), ["no host element was found"]);
  assert.ok(
    judgeGeometry({ rect: rect({ width: 0 }), position: "fixed", viewport: desktop }).some((x) =>
      x.includes("no size"),
    ),
  );
  assert.ok(
    judgeGeometry({ rect: rect({ right: 1300 }), position: "fixed", viewport: desktop }).some((x) =>
      x.includes("right of"),
    ),
  );
  assert.ok(
    judgeGeometry({ rect: rect({ top: 10, bottom: 100 }), position: "fixed", viewport: desktop }).some((x) =>
      x.includes("anchored at the bottom"),
    ),
  );
});
