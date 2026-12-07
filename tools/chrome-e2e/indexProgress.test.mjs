import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeProgress } from "./golden/judge.mjs";
import { createProgressSampler, createTarballHold } from "./indexProgress.mjs";

const JOB_RUNNING = [{ text: "Indexing 0 of 402 files (0%)", buttons: [{ label: "Cancel", visible: true }] }];
const JOB_RUNNING_EARLY = [{ text: "Indexing", buttons: [{ label: "Cancel", visible: true }] }];
const JOB_FINISHED = [
  {
    text: "Partial index: definitions are shown only where verified.",
    buttons: [{ label: "Dismiss", visible: true }],
  },
];
const IDLE = [{ text: "Index this version", buttons: [{ label: "Start indexing", visible: true }] }];
const EXPECT = { minProgressStates: 2, requireCancelOnRunning: true };

const manualClock = () => {
  let t = 0;
  const timers = [];
  return {
    now: () => ++t,
    setTimer: (fn, ms) => {
      const timer = { fn, ms, cleared: false, unref: () => {} };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      timer.cleared = true;
    },
    fire: (i = 0) => {
      if (!timers[i].cleared) timers[i].fn();
    },
    timers,
  };
};

// A page whose card list is scripted per read. The "in flight" read is the one the sampler started before the job ended.
const scriptedPage = (reads) => {
  let i = 0;
  return {
    readCards: async () => reads[Math.min(i++, reads.length - 1)],
    get reads() {
      return i;
    },
  };
};

test("sampler: the finished card the caller already saw end the job is sampled by stop(), so running-then-finished is recorded", async () => {
  // The loop's last read began while the job still ran (a slow DOM read); the job then ended, the caller saw the finished card and stopped
  // the sampler. Before the fix the sampler returned only running states and INDEX-003 failed its ordering check.
  let release = () => {};
  const inFlight = new Promise((r) => {
    release = r;
  });
  let phase = "early";
  const sampler = createProgressSampler({
    readCards: async () => {
      if (phase === "early") {
        phase = "slow";
        return JOB_RUNNING_EARLY;
      }
      if (phase === "slow") {
        phase = "finished";
        const snapshot = JOB_RUNNING; // the DOM snapshot is taken now, before the job ends
        await inFlight; // and delivered only after it
        return snapshot;
      }
      return JOB_FINISHED;
    },
    sleep: async () => {},
  });
  while (phase !== "finished") await new Promise((r) => setImmediate(r)); // the slow read is in flight
  const stopping = sampler.stop();
  release();
  const { texts, cancelSeen } = await stopping;
  assert.deepEqual(texts, [
    "Indexing",
    "Indexing 0 of 402 files (0%)",
    "Partial index: definitions are shown only where verified.",
  ]);
  assert.equal(cancelSeen, true);
  assert.equal(judgeProgress({ progress: texts, runningCardHasCancel: cancelSeen }, EXPECT).ok, true);
});

test("judge: running states only (the sample taken before the finished card appeared) fail the ordering check and nothing else", () => {
  const verdict = judgeProgress(
    { progress: ["Indexing", "Indexing 0 of 402 files (0%)"], runningCardHasCancel: true },
    EXPECT,
  );
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.reasons, ["a running state followed by a finished state was not observed in that order"]);
});

test("sampler: a finished card that was never shown is not invented, and a missing running card is still reported by the judge", async () => {
  const page = scriptedPage([IDLE, JOB_FINISHED]);
  const sampler = createProgressSampler({ readCards: page.readCards, sleep: async () => {} });
  const { texts, cancelSeen } = await sampler.stop();
  assert.deepEqual(texts, ["Partial index: definitions are shown only where verified."]);
  assert.equal(cancelSeen, false);
  assert.equal(judgeProgress({ progress: texts, runningCardHasCancel: cancelSeen }, EXPECT).ok, false);
});

test("sampler: the idle view and the offer are not job cards, the first state is announced once, a visible Cancel releases the hold", async () => {
  const clock = manualClock();
  const hold = createTarballHold(clock);
  const gate = hold.hold("u");
  let released = false;
  gate.then(() => {
    released = true;
  });
  let announced = 0;
  const page = scriptedPage([IDLE, JOB_RUNNING, JOB_RUNNING, JOB_FINISHED]);
  const sampler = createProgressSampler({
    readCards: page.readCards,
    sleep: async () => {},
    onFirstState: async () => {
      announced += 1;
    },
    onRunningCard: () => hold.markRunningCard(),
  });
  const { texts } = await sampler.stop();
  await gate;
  assert.equal(announced, 1);
  assert.equal(released, true);
  assert.equal(hold.evidence.releasedBy, "running-card");
  assert.ok(!texts.includes("Index this version"));
});

test("hold: the first request is held until the running card is recorded, then released by it", async () => {
  const clock = manualClock();
  const hold = createTarballHold(clock);
  let released = false;
  const gate = hold.hold("https://codeload.github.com/o/r/tar.gz/sha").then(() => {
    released = true;
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(released, false);
  assert.equal(hold.evidence.requestedAt !== null, true);
  hold.markRunningCard();
  await gate;
  assert.equal(released, true);
  assert.equal(hold.evidence.releasedBy, "running-card");
  assert.equal(clock.timers[0].cleared, true, "the failsafe timer is cleared on release");
});

test("hold: a second request for the same URL after release passes through at once (one-shot), and is counted", async () => {
  const clock = manualClock();
  const hold = createTarballHold(clock);
  const first = hold.hold("u");
  hold.markRunningCard();
  await first;
  const releasedAt = hold.evidence.releasedAt;
  await hold.hold("u"); // before the fix this promise never resolved: the guard was spent and the request re-armed it
  await hold.hold("u");
  assert.equal(hold.evidence.laterRequests, 2);
  assert.equal(hold.evidence.releasedAt, releasedAt, "the evidence of the first release is not overwritten");
  assert.equal(hold.evidence.releasedBy, "running-card");
});

test("hold: a request that arrives after the running card was recorded is not held and says so", async () => {
  const clock = manualClock();
  const hold = createTarballHold(clock);
  hold.markRunningCard();
  await hold.hold("u");
  assert.equal(hold.evidence.releasedBy, "running-card-already-recorded");
  assert.equal(clock.timers.length, 0, "no failsafe timer is armed when nothing is held");
});

test("hold: the failsafe only prevents a hang, names itself, and the judge fails INDEX-003 on it", async () => {
  const clock = manualClock();
  const hold = createTarballHold({ ...clock, failsafeMs: 30_000 });
  const gate = hold.hold("u");
  assert.equal(clock.timers[0].ms, 30_000);
  clock.fire();
  await gate;
  assert.equal(hold.evidence.releasedBy, "failsafe-30s");
  const verdict = judgeProgress(
    {
      progress: ["Indexing", "Partial index: definitions are shown only where verified."],
      runningCardHasCancel: true,
      tarballHold: hold.evidence,
    },
    EXPECT,
  );
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.reasons, [
    "the held tarball was released by the 30 s failsafe, not by a recorded running card",
  ]);
});

test("hold: a running card recorded after a release changes nothing", async () => {
  const clock = manualClock();
  const hold = createTarballHold(clock);
  const gate = hold.hold("u");
  clock.fire();
  await gate;
  hold.markRunningCard();
  assert.equal(hold.evidence.releasedBy, "failsafe-30s");
  assert.notEqual(hold.evidence.runningCardAt, null);
});
