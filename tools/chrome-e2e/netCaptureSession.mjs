// The CDP side of the network capture (CIB-32): attach to EVERY target of the browser (pages, the extension's service worker, the offscreen
// document, workers) in flattened sessions and enable `Network` on each BEFORE its first request (`waitForDebuggerOnStart`, resumed after
// `Network.enable`). Targets that already existed are swept up with `Target.getTargets`. Each target is attached once (keyed by targetId).
// A new document (the offscreen document) attaches with an EMPTY url and only then navigates to its chrome-extension:// url, so the target's
// info is refreshed from `Target.targetInfoChanged` and from every sweep: its context is judged by its url NOW, never the placeholder.
// The `cdp` argument is the object of cdp.mjs (`send`, `onEvent`); a fake with the same two members tests this without a browser.
import { classifyTarget } from "./netCapture.mjs";

const ATTACHABLE = ["page", "service_worker", "worker", "shared_worker", "background_page", "iframe"];
// The offscreen document is a target of type `other`; only an extension's own `other` target is swept (never the browser's internals).
const isAttachable = (t) =>
  ATTACHABLE.includes(t.type) || (t.type === "other" && String(t.url ?? "").startsWith("chrome-extension://"));
const GONE = /closed|not found|no target|detached/i;

export class CaptureSession {
  errors = [];
  #cdp;
  #recorder;
  #attached = new Set();
  #enabled = new Map(); // targetId -> latest known targetInfo of a target Network was enabled on
  #inflight = new Set();
  #latest = new Map(); // targetId -> newest info seen (an info change can arrive before Network.enable returns)
  #attachRec = new Map(); // targetId -> attach record (a paused attach replaces a sweep record; a sweep never re-attaches a target)
  #now;

  constructor({ cdp, recorder, now = () => Date.now() }) {
    let last = 0;
    this.#now = () => (last = Math.max(last, now())); // never steps backwards: the stamps of one record are non-decreasing
    this.#cdp = cdp;
    this.#recorder = recorder;
  }

  async start() {
    this.#cdp.onEvent = (m) => this.#onEvent(m);
    await this.#cdp.send("Target.setDiscoverTargets", { discover: true });
    await this.#cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await this.sweep();
  }

  /** Attach to every attachable target not attached yet (targets that existed before, or appeared without an attach event). */
  async sweep() {
    const { targetInfos } = await this.#cdp.send("Target.getTargets");
    for (const t of targetInfos) this.#refresh(t);
    await Promise.all(
      targetInfos
        .filter((t) => isAttachable(t) && !this.#attached.has(t.targetId))
        .map(async (t) => {
          this.#attached.add(t.targetId);
          try {
            const { sessionId } = await this.#cdp.send("Target.attachToTarget", {
              targetId: t.targetId,
              flatten: true,
            });
            await this.#setup({ sessionId, targetInfo: t, waitingForDebugger: false });
          } catch (e) {
            this.#fail(t, e);
          }
        }),
    );
  }

  /** Contexts on which Network was successfully enabled (what the capture can see at all). */
  enabledContexts() {
    return [...new Set([...this.#enabled.values()].map((t) => classifyTarget(t, this.#recorder.extensionId)))].sort();
  }

  /** The target's current description reaches the recorder (request attribution) and the enabled-context record. */
  #refresh(info) {
    this.#latest.set(info.targetId, info);
    this.#recorder.updateTarget(info);
    if (this.#enabled.has(info.targetId))
      this.#enabled.set(info.targetId, { ...this.#enabled.get(info.targetId), ...info });
  }

  /**
   * One attach record per target Network was enabled on: how it was attached and when (epoch ms, the clock the recorder stamps requests
   * with). `paused-before-resume` = attached while paused (waitForDebuggerOnStart), Network.enable acknowledged, THEN resumed;
   * `sweep-after-the-fact` = attached by a sweep or an unpaused event, after the target could already have made requests. The judge reads
   * these records (never a derived list) and checks them against the requests' own times.
   */
  attachRecords() {
    return [...this.#attachRec.values()].map((a) => ({
      ...a,
      context: classifyTarget({ ...a, ...this.#latest.get(a.targetId) }, this.#recorder.extensionId),
      url: String(this.#latest.get(a.targetId)?.url ?? a.url ?? "").slice(0, 120),
    }));
  }

  /** The session of a target, once attached (for page commands). */
  sessionFor = new Map();

  async settle() {
    while (this.#inflight.size > 0) await Promise.allSettled([...this.#inflight]);
  }

  #onEvent(m) {
    if (m.method === "Target.attachedToTarget") {
      // from the browser (top-level targets) or from a page / worker session (its child workers)
      const { sessionId, targetInfo, waitingForDebugger } = m.params;
      if (this.#attached.has(targetInfo.targetId) && !waitingForDebugger) return;
      this.#attached.add(targetInfo.targetId);
      this.#track(this.#setup({ sessionId, targetInfo, waitingForDebugger }));
    } else if (m.method === "Target.targetInfoChanged") {
      this.#refresh(m.params.targetInfo);
    } else if (m.method === "Target.targetCreated" && isAttachable(m.params.targetInfo)) {
      this.#track(
        new Promise((r) => setTimeout(r, 300))
          .then(() => this.sweep())
          .catch((e) => this.errors.push(`sweep: ${e.message}`)),
      );
    } else {
      this.#recorder.onEvent(m);
    }
  }

  #track(p) {
    this.#inflight.add(p);
    p.finally(() => this.#inflight.delete(p));
  }

  async #setup({ sessionId, targetInfo, waitingForDebugger }) {
    targetInfo = { ...targetInfo, ...this.#latest.get(targetInfo.targetId) };
    this.#recorder.registerSession(sessionId, targetInfo);
    this.sessionFor.set(targetInfo.targetId, sessionId);
    const attachedAt = this.#now();
    let record = null;
    try {
      await this.#cdp.send("Network.enable", {}, sessionId, 20_000);
      this.#enabled.set(targetInfo.targetId, { ...targetInfo, ...this.#latest.get(targetInfo.targetId) });
      record = {
        targetId: targetInfo.targetId,
        type: String(targetInfo.type ?? ""),
        url: String(targetInfo.url ?? "").slice(0, 120),
        attachMode: waitingForDebugger ? "paused-before-resume" : "sweep-after-the-fact",
        attachedAt,
        networkEnabledAt: this.#now(),
        resumedAt: null,
      };
      this.#attachRec.set(targetInfo.targetId, record); // an attach event for an already attached target is ignored unless it is the paused one
      await this.#cdp
        .send(
          "Target.setAutoAttach",
          { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
          sessionId,
          20_000,
        )
        .catch(() => {});
    } catch (e) {
      this.#fail(targetInfo, e);
    } finally {
      if (waitingForDebugger && record !== null) record.resumedAt = this.#now();
      if (waitingForDebugger)
        await this.#cdp.send("Runtime.runIfWaitingForDebugger", {}, sessionId, 20_000).catch(() => {});
    }
  }

  #fail(target, e) {
    const msg = String(e?.message ?? e);
    if (!GONE.test(msg)) this.errors.push(`${target.type} ${String(target.url).slice(0, 80)}: ${msg.slice(0, 160)}`);
  }
}
