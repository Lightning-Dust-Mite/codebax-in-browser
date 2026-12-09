// node --test tools/chrome-e2e/productPathCompare.test.mjs: the pure comparison of the extension session and the no-extension control.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COMPARE_LABEL,
  compareSessions,
  formatComparison,
  kindTotals,
  perKindGrowth,
  storageGrowth,
} from "./productPathCompare.mjs";

const proc = (kind, mb, status = "ok") => ({ pid: 1, kind, status, mb });
/** n pre samples; browser grows by `browserStep` per cycle, gpu is flat; withExt adds an extension renderer at cycle 1 only. */
function session({ n, browserStep, control, outcome = "complete", withExt = false }) {
  const samples = Array.from({ length: n }, (_, i) => ({
    name: "pre",
    cycle: i + 1,
    mb: 0,
    okCount: 0,
    procs: [
      proc("browser", 50 + browserStep * i),
      proc("gpu-process", 30),
      ...(withExt && i === 0 ? [proc("renderer+ext", 20)] : []),
      proc("renderer", 80, i === 5 ? "failed" : "ok"),
    ],
  }));
  return { kind: "product-path-session", outcome, provenance: { control }, samples };
}

test("kindTotals sums only measured processes", () => {
  assert.deepEqual(kindTotals({ procs: [proc("a", 1), proc("a", 2), proc("b", 5, "failed")] }), { a: 3 });
});

test("perKindGrowth: early window excludes navigation 1, last window is the tail", () => {
  const g = perKindGrowth(session({ n: 21, browserStep: 1, control: false, withExt: true }));
  assert.equal(g.window, 10);
  // early cycles 2..11 -> indices 1..10 mean 55.5; last cycles 12..21 -> indices 11..20 mean 65.5
  assert.deepEqual(g.kinds.browser, { early: 55.5, late: 65.5, delta: 10 });
  assert.equal(g.kinds["gpu-process"].delta, 0);
  assert.equal(g.kinds["renderer+ext"].early, 0);
  assert.equal(g.processCount.min, 3);
});

test("perKindGrowth: short sessions shrink the window, too short gives none", () => {
  assert.equal(perKindGrowth(session({ n: 5, browserStep: 1, control: false })).window, 2);
  assert.deepEqual(perKindGrowth(session({ n: 2, browserStep: 1, control: false })).kinds, {});
});

test("compareSessions: per-kind difference is extension minus control, union of kinds", () => {
  const cmp = compareSessions(
    session({ n: 21, browserStep: 1, control: false, withExt: true }),
    session({ n: 21, browserStep: 0.4, control: true }),
  );
  assert.deepEqual(cmp.problems, []);
  const row = (k) => cmp.rows.find((r) => r.kind === k);
  assert.deepEqual(row("browser"), { kind: "browser", extensionDelta: 10, controlDelta: 4, difference: 6 });
  assert.equal(row("renderer+ext").controlDelta, null);
  assert.equal(row("renderer+ext").difference, null);
  assert.equal(cmp.total.difference, 6);
  assert.equal(cmp.label, COMPARE_LABEL);
});

test("compareSessions flags swapped inputs and incomplete runs instead of hiding them", () => {
  const ext = session({ n: 21, browserStep: 1, control: false });
  const ctl = session({ n: 21, browserStep: 0, control: true, outcome: "aborted" });
  const cmp = compareSessions(ctl, ext);
  assert.equal(cmp.problems.length, 3);
  assert.ok(cmp.problems.some((p) => /not complete/.test(p)));
  assert.ok(cmp.problems.some((p) => /provenance.control is true/.test(p)));
  assert.ok(cmp.problems.some((p) => /not a control session/.test(p)));
});

test("compareSessions with a non-session input gives no rows", () => {
  const cmp = compareSessions({}, session({ n: 21, browserStep: 0, control: true }));
  assert.equal(cmp.rows.length, 0);
  assert.match(formatComparison(cmp), /NOT_VERIFIED/);
});

test("formatComparison prints the label, a row per kind and says attribution is not verified", () => {
  const out = formatComparison(
    compareSessions(
      session({ n: 21, browserStep: 1, control: false }),
      session({ n: 21, browserStep: 0.4, control: true }),
    ),
  );
  assert.ok(out.startsWith(COMPARE_LABEL));
  assert.match(out, /browser\s+\+10\.0\s+\+4\.0\s+\+6\.0/);
  assert.match(out, /gpu-process\s+\+0\.0\s+\+0\.0\s+\+0\.0/);
  assert.match(out, /Attribution stays NOT_VERIFIED/);
});

/** Adds a storage reading (MB usage growing by `stepMb` per cycle) to the post_+0s sample of every cycle; `null` readings failed soft. */
function withStorage(sess, stepMb, source, nullAt = []) {
  const pre = sess.samples.filter((s) => s.name === "pre");
  const post = pre.map((s, i) => ({
    ...s,
    name: "post_+0s",
    storage: nullAt.includes(i) ? null : { source, usageBytes: (10 + stepMb * i) * 2 ** 20, quotaBytes: 1e9 },
  }));
  return { ...sess, samples: [...sess.samples, ...post] };
}

test("storageGrowth: same windows, skips null readings, null without readings", () => {
  const s = withStorage(session({ n: 21, browserStep: 0, control: false }), 1, "extension-service-worker");
  assert.deepEqual(storageGrowth(s), { readings: 21, window: 10, source: "extension-service-worker", deltaMb: 10 });
  assert.equal(storageGrowth(session({ n: 21, browserStep: 0, control: false })), null);
  const soft = withStorage(session({ n: 21, browserStep: 0, control: false }), 1, "x", [3, 4, 5]);
  assert.equal(storageGrowth(soft).readings, 18);
});

test("compare prints a storage row when storage is present, and nothing when it is absent", () => {
  const ext = withStorage(session({ n: 21, browserStep: 1, control: false }), 2, "extension-service-worker");
  const ctl = withStorage(session({ n: 21, browserStep: 0.4, control: true }), 0.5, "page-origin");
  const cmp = compareSessions(ext, ctl);
  assert.deepEqual(cmp.storage, {
    extensionDeltaMb: 20,
    controlDeltaMb: 5,
    difference: 15,
    sources: { extension: "extension-service-worker", control: "page-origin" },
  });
  assert.match(formatComparison(cmp), /storage \(est\.\)\s+\+20\.0\s+\+5\.0\s+\+15\.0/);
  const plain = compareSessions(
    session({ n: 21, browserStep: 1, control: false }),
    session({ n: 21, browserStep: 0.4, control: true }),
  );
  assert.equal(plain.storage, null);
  assert.doesNotMatch(formatComparison(plain), /storage/);
  const oneSided = compareSessions(ext, session({ n: 21, browserStep: 0.4, control: true }));
  assert.match(formatComparison(oneSided), /storage \(est\.\)\s+\+20\.0\s+n\/a\s+n\/a/);
});

test("compare accepts the idle arm (control false, extensionIdle true) as the extension side", () => {
  const idle = session({ n: 21, browserStep: 0.5, control: false });
  idle.provenance.extensionIdle = true;
  assert.deepEqual(compareSessions(idle, session({ n: 21, browserStep: 0.4, control: true })).problems, []);
});
