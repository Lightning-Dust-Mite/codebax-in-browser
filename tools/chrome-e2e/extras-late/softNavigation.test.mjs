import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeSoftNavigation } from "./softNavigation.mjs";

const good = { softNavigated: true, lazyAfterNavigation: 0, lazyAfterIntent: 1, staleChip: true, sameDocument: true };

test("judgeSoftNavigation: dormant through the navigation, loaded once by the intent, refusing on the stale hint", () => {
  assert.equal(judgeSoftNavigation(good).ok, true);
});

test("judgeSoftNavigation: each missing property is a failure naming it", () => {
  for (const [k, v] of Object.entries({
    softNavigated: false,
    lazyAfterNavigation: 1,
    lazyAfterIntent: 0,
    staleChip: false,
    sameDocument: false,
  })) {
    const r = judgeSoftNavigation({ ...good, [k]: v });
    assert.equal(r.ok, false, k);
    assert.equal(r.problems.length, 1, k);
  }
  assert.equal(judgeSoftNavigation({ ...good, lazyAfterIntent: 2 }).ok, false);
});
