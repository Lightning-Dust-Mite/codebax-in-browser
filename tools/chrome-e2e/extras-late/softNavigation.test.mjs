import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeSoftNavigation } from "./softNavigation.mjs";

const good = {
  startedOnNonBlobPage: true,
  softNavigated: true,
  lazyAfterNavigation: 0,
  lazyAfterSynthetic: 0,
  lazyAfterIntent: 1,
  armedInSameDocument: true,
  sameDocument: true,
};

test("judgeSoftNavigation: non-blob start, dormant through the navigation, one chunk load after the intent", () => {
  assert.equal(judgeSoftNavigation(good).ok, true);
});

test("judgeSoftNavigation: each missing property is a failure naming it", () => {
  for (const [k, v] of Object.entries({
    startedOnNonBlobPage: false,
    softNavigated: false,
    lazyAfterNavigation: 1,
    lazyAfterSynthetic: 1,
    armedInSameDocument: false,
    lazyAfterIntent: 0,
    sameDocument: false,
  })) {
    const r = judgeSoftNavigation({ ...good, [k]: v });
    assert.equal(r.ok, false, k);
    assert.equal(r.problems.length, 1, k);
  }
  assert.equal(judgeSoftNavigation({ ...good, lazyAfterIntent: 2 }).ok, false);
});
