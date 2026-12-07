// CIB-103: the two pieces of the hosted harness that make GJ-TS-INDEX-003 (a running job state, then the finished state) observable without a
// machine-tuned sleep. Tooling only; it imports nothing from the extension. Both are driven by injected readers and clocks so the orderings
// that flaked on hosted CI are reproduced in a unit test (indexProgress.test.mjs), not only in a browser run.

/**
 * Hold the response to ONE request per URL until a running job card has been recorded, then release it.
 * The first request for a URL is held. Every later request for the same URL passes through at once: the hold is one-shot, so a retried
 * download can neither be held a second time nor hang on a guard that has already been used.
 * The failsafe (default 30 s, started when the held request arrives) only prevents a hang. It is never a pass: the judge fails INDEX-003
 * when `releasedBy` is "failsafe-30s".
 * `evidence` is the record: when the request arrived, when the running card was first recorded, when and why it was released, and how many
 * later requests for the same URL passed through.
 */
export function createTarballHold({ now, failsafeMs = 30_000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const evidence = { requestedAt: null, runningCardAt: null, releasedAt: null, releasedBy: null, laterRequests: 0 };
  const seen = new Set();
  let release = null;
  return {
    evidence,
    /** Call when a running job card (a visible Cancel button) has been recorded. */
    markRunningCard() {
      evidence.runningCardAt ??= now();
      if (release !== null) release("running-card");
    },
    /** @returns {Promise<void>} resolves when the response for this request may be sent */
    hold(url) {
      if (seen.has(url)) {
        evidence.laterRequests += 1;
        return Promise.resolve();
      }
      seen.add(url);
      evidence.requestedAt = now();
      return new Promise((resolve) => {
        let timer = null;
        const done = (by) => {
          if (evidence.releasedAt !== null) return;
          evidence.releasedAt = now();
          evidence.releasedBy = by;
          release = null;
          if (timer !== null) clearTimer(timer);
          resolve();
        };
        release = done;
        if (evidence.runningCardAt !== null) done("running-card-already-recorded");
        else {
          timer = setTimer(() => done("failsafe-30s"), failsafeMs);
          timer?.unref?.();
        }
      });
    },
  };
}

/**
 * Sample the visible job card text while an index job runs: the distinct texts in order of first sight.
 * `readCards()` returns the cards now on the page ({ text, buttons: [{ label, visible }] }). The offer ("Index this version") and the idle
 * view ("Start indexing") are not job cards. A job card with a visible Cancel is the running card: it is recorded and `onRunningCard` is called.
 * `stop()` quiesces the loop and then takes ONE MORE sample before returning. Without it the loop's last read can be older than the moment the
 * caller saw the job end (a slow hosted DOM read), so the finished card, which stays on the page until it is dismissed, was never sampled
 * and the running states were the only ones recorded.
 */
export function createProgressSampler({
  readCards,
  sleep,
  onFirstState = async () => {},
  onRunningCard = () => {},
  pollMs = 25,
}) {
  const texts = [];
  let live = true;
  let announced = false;
  let cancelSeen = false;
  const sampleOnce = async () => {
    const job = (await readCards()).filter(
      (c) => !c.buttons.some((b) => /^(Index this version|Start indexing)$/.test(b.label)),
    );
    const text = job.map((c) => c.text).join(" | ");
    if (text !== "" && texts.at(-1) !== text) {
      texts.push(text);
      if (!announced) {
        announced = true;
        await onFirstState();
      }
    }
    if (job.some((c) => c.buttons.some((b) => b.label === "Cancel" && b.visible))) {
      cancelSeen = true;
      onRunningCard();
    }
  };
  const loop = (async () => {
    while (live) {
      await sampleOnce();
      await sleep(pollMs);
    }
  })();
  return {
    async stop() {
      live = false;
      await loop;
      await sampleOnce();
      return { texts, cancelSeen };
    },
  };
}
