import assert from "node:assert/strict";
import { test } from "node:test";
import { createAbortStamps, MAX_ABORT_STAMPS, schedulerProbe, wrapAbort } from "./abortStamps.mjs";

const clock = () => {
  let t = 1000;
  return { tick: (ms) => (t += ms), epochNow: () => t };
};

test("an abort of an unrelated controller BEFORE the fire is never stamped", () => {
  const c = clock();
  const s = createAbortStamps(c);
  s.arm();
  s.onAbort({}); // before the fire: not listening
  c.tick(10);
  s.listen();
  assert.deepEqual(s.list(), []);
});

test("after the fire each distinct controller's first abort is stamped in call order", () => {
  const c = clock();
  const s = createAbortStamps(c);
  const a = {};
  const b = {};
  s.arm();
  s.listen();
  c.tick(5);
  s.onAbort(a);
  c.tick(7);
  s.onAbort(b);
  assert.deepEqual(s.list(), [1005, 1012]);
});

test("a repeated abort of an already stamped controller is ignored", () => {
  const c = clock();
  const s = createAbortStamps(c);
  const a = {};
  s.arm();
  s.listen();
  s.onAbort(a);
  c.tick(3);
  s.onAbort(a);
  assert.deepEqual(s.list(), [1000]);
});

test("arm clears the log, forgets controllers and stops listening", () => {
  const c = clock();
  const s = createAbortStamps(c);
  const a = {};
  s.arm();
  s.listen();
  s.onAbort(a);
  s.arm();
  assert.deepEqual(s.list(), []);
  s.onAbort(a); // not listening again until the next fire
  assert.deepEqual(s.list(), []);
  s.listen();
  s.onAbort(a); // the same controller counts again in the new run
  assert.equal(s.list().length, 1);
});

test("the log is bounded and list() is a copy", () => {
  const s = createAbortStamps(clock());
  s.arm();
  s.listen();
  for (let i = 0; i < MAX_ABORT_STAMPS + 5; i++) s.onAbort({});
  assert.equal(s.list().length, MAX_ABORT_STAMPS);
  s.list().push(1);
  assert.equal(s.list().length, MAX_ABORT_STAMPS);
});

test("a missing run with no abort at all gives an empty list", () => {
  const s = createAbortStamps(clock());
  s.arm();
  s.listen();
  assert.deepEqual(s.list(), []);
});

test("schedulerProbe: typeof of the global, postTask and yield; never throws without a scheduler", () => {
  assert.deepEqual(schedulerProbe({}), { scheduler: "undefined", postTask: "undefined", yield: "undefined" });
  assert.deepEqual(schedulerProbe(undefined), { scheduler: "undefined", postTask: "undefined", yield: "undefined" });
  assert.deepEqual(schedulerProbe({ scheduler: { postTask() {} } }), {
    scheduler: "object",
    postTask: "function",
    yield: "undefined",
  });
  assert.deepEqual(schedulerProbe({ scheduler: { postTask() {}, yield() {} } }), {
    scheduler: "object",
    postTask: "function",
    yield: "function",
  });
});

test("the default clock is the worker epoch clock (timeOrigin + now), not a bare performance.now()", () => {
  const s = createAbortStamps();
  s.arm();
  s.listen();
  s.onAbort({});
  const [t] = s.list();
  assert.ok(Math.abs(t - Date.now()) < 5000, `stamp ${t} is not near the epoch clock ${Date.now()}`);
  assert.ok(t > 1e12);
});

test("noteError counts, arm resets the count", () => {
  const s = createAbortStamps(clock());
  s.noteError();
  s.noteError();
  assert.equal(s.errorCount(), 2);
  s.arm();
  assert.equal(s.errorCount(), 0);
});

const fakeProto = () => {
  const calls = [];
  class C {
    abort(...args) {
      calls.push({ self: this, args });
      return "real-result";
    }
  }
  return { proto: C.prototype, C, calls };
};

test("wrapAbort: stamps, then delegates with the same this, arguments and result", () => {
  const { proto, C, calls } = fakeProto();
  const stamps = [];
  const r = wrapAbort(proto, { onAbort: (t) => stamps.push(t), noteError() {} });
  assert.deepEqual(r, { installed: true });
  const c = new C();
  const reason = new Error("why");
  assert.equal(c.abort(reason, 2), "real-result");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].self, c);
  assert.deepEqual(calls[0].args, [reason, 2]);
  assert.deepEqual(stamps, [c]);
});

test("wrapAbort: a throwing stamp is swallowed and counted, abort still happens", () => {
  const { proto, C, calls } = fakeProto();
  let errors = 0;
  wrapAbort(proto, {
    onAbort() {
      throw new Error("stamp fault");
    },
    noteError() {
      errors++;
    },
  });
  assert.equal(new C().abort("x"), "real-result");
  assert.equal(calls.length, 1);
  assert.equal(errors, 1);
});

test("wrapAbort: even a throwing error counter cannot alter abort behaviour", () => {
  const { proto, C, calls } = fakeProto();
  wrapAbort(proto, {
    onAbort() {
      throw new Error("a");
    },
    noteError() {
      throw new Error("b");
    },
  });
  assert.equal(new C().abort(), "real-result");
  assert.equal(calls.length, 1);
});

test("wrapAbort: a throw of the real abort propagates unchanged", () => {
  const boom = new Error("real throws");
  const proto = {
    abort() {
      throw boom;
    },
  };
  wrapAbort(proto, { onAbort() {}, noteError() {} });
  assert.throws(
    () => proto.abort(),
    (e) => e === boom,
  );
});

test("wrapAbort: never double-wrapped; a second install is a no-op and stamps once", () => {
  const { proto, C } = fakeProto();
  const stamps = [];
  const sink = { onAbort: (t) => stamps.push(t), noteError() {} };
  assert.equal(wrapAbort(proto, sink).installed, true);
  const first = proto.abort;
  assert.equal(wrapAbort(proto, sink).installed, false);
  assert.equal(proto.abort, first);
  new C().abort();
  assert.equal(stamps.length, 1);
});

test("wrapAbort refuses a prototype without an abort function", () => {
  assert.throws(() => wrapAbort({}, { onAbort() {}, noteError() {} }), /not a function/);
});

test("wrapAbort on the real AbortController: signal aborted, reason preserved, events fire, even with a throwing stamp", () => {
  const saved = AbortController.prototype.abort;
  try {
    let errors = 0;
    wrapAbort(AbortController.prototype, {
      onAbort() {
        throw new Error("stamp fault");
      },
      noteError() {
        errors++;
      },
    });
    const c = new AbortController();
    let fired = 0;
    c.signal.addEventListener("abort", () => fired++);
    const reason = new Error("custom");
    assert.equal(c.abort(reason), undefined);
    assert.equal(c.signal.aborted, true);
    assert.equal(c.signal.reason, reason);
    assert.equal(fired, 1);
    assert.equal(errors, 1);
    const d = new AbortController();
    d.abort();
    assert.equal(d.signal.aborted, true);
    assert.equal(d.signal.reason.name, "AbortError");
  } finally {
    AbortController.prototype.abort = saved;
  }
});

test("wrapAbort end to end with the stamp log: only the first abort of each controller after the fire is recorded", () => {
  const saved = AbortController.prototype.abort;
  try {
    const log = createAbortStamps(clock());
    wrapAbort(AbortController.prototype, log);
    log.arm();
    new AbortController().abort(); // before the fire: unrelated
    log.listen();
    const a = new AbortController();
    a.abort();
    a.abort();
    new AbortController().abort();
    assert.equal(log.list().length, 2);
    assert.equal(log.errorCount(), 0);
  } finally {
    AbortController.prototype.abort = saved;
  }
});
